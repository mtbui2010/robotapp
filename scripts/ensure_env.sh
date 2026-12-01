#!/usr/bin/env bash
# scripts/ensure_env.sh [ensure|bin]   the node environment of the dashboard (called by the Makefile; see its header)
#   ensure  make the node env exist, check node >= 18.17 (Next 14), run `npm install` in frontend/ when needed
#   bin     print "<env bin dir>:" (or nothing) so the Makefile can do PATH="$(... bin)$PATH"; never creates anything
#
# Target env, in order of precedence (same words as kcare_robot's `make install`):
#   NODE=/path/to/node         that exact node (implies USE_CURRENT=1)
#   USE_CURRENT=1              the `node` already on PATH (nvm, system, an activated env); never creates anything
#   ENV_PREFIX=/path/to/env    a conda env by path
#   CONDA_ENV=name             a conda env by name (default 'rapp', nodejs=20 from conda-forge, no sudo)
#   USE_EXISTING=1             never create the conda env; fail with the list of envs when it is absent
#   FORCE=1                    allow conda base / the system node (refused otherwise)
# npm install runs when frontend/node_modules is missing or package-lock.json is newer than
# node_modules/.package-lock.json. A node_modules symlink (another checkout's) is left alone.
set -euo pipefail

CMD=${1:-ensure}
ROOT=$(cd "$(dirname "$0")/.." && pwd)
TAG="[robotapp]"
CONDA_ENV=${CONDA_ENV:-rapp}; ENV_PREFIX=${ENV_PREFIX:-}; NODE=${NODE:-}
USE_EXISTING=${USE_EXISTING:-0}; USE_CURRENT=${USE_CURRENT:-0}; FORCE=${FORCE:-0}
NODE_SPEC=${NODE_SPEC:-nodejs=20}
MIN_MAJOR=18; MIN_MINOR=17
[ -n "$NODE" ] && USE_CURRENT=1
CONDA_BIN=$(command -v mamba || command -v conda || true)
conda_base() { { command -v conda >/dev/null 2>&1 && conda info --base 2>/dev/null; } || "$CONDA_BIN" info 2>/dev/null | sed -n 's/^ *base environment *: *\([^ ]*\).*/\1/p' | head -1; }
die() { echo "$TAG $*" >&2; exit 1; }

if [ "$CMD" = bin ]; then   # quiet, never fails, never creates
  if [ "$USE_CURRENT" = 1 ]; then n=${NODE:-$(command -v node || true)}; [ -x "$n" ] && echo "$(dirname "$n"):"
  elif [ -n "$CONDA_BIN" ]; then p=${ENV_PREFIX:-$(conda_base)/envs/$CONDA_ENV}; [ -x "$p/bin/node" ] && echo "$p/bin:"
  fi
  exit 0
fi
[ "$CMD" = ensure ] || die "usage: ensure_env.sh ensure|bin"

# ── 1. the target node ───────────────────────────────────────────────────────
base=""; [ -n "$CONDA_BIN" ] && base=$(conda_base 2>/dev/null || true)
if [ "$USE_CURRENT" = 1 ]; then
  NODE_EXE=${NODE:-$(command -v node || true)}
  [ -n "$NODE_EXE" ] && [ -x "$NODE_EXE" ] || die "no node found${NODE:+ at $NODE}. Install one (make install creates conda env '$CONDA_ENV' with $NODE_SPEC) or point NODE=/path/to/node."
  BIN_DIR=$(dirname "$NODE_EXE"); PREFIX=$(dirname "$BIN_DIR"); risky=""
  [ -n "$base" ] && [ "$PREFIX" = "$base" ] && risky="the conda base env"
  case "$NODE_EXE" in /usr/bin/*|/bin/*) risky="the SYSTEM node" ;; esac
  [ -z "$risky" ] || [ "$FORCE" = 1 ] || die "$NODE_EXE is $risky: refused. Use a conda env (CONDA_ENV=name) or confirm with FORCE=1."
  echo "$TAG using the current node: $NODE_EXE"
else
  [ -n "$CONDA_BIN" ] || die "conda (or mamba) not found on PATH. Install miniconda, or use a node you already have: make run USE_CURRENT=1"
  PREFIX=${ENV_PREFIX:-$base/envs/$CONDA_ENV}; BIN_DIR=$PREFIX/bin; NODE_EXE=$BIN_DIR/node
  [ "$PREFIX" != "$base" ] || [ "$FORCE" = 1 ] || die "$PREFIX is the conda base env: refused. Use CONDA_ENV=name or confirm with FORCE=1."
  if [ -x "$NODE_EXE" ]; then :
  elif [ -d "$PREFIX/conda-meta" ]; then
    die "the env at $PREFIX has no node. Fix: $CONDA_BIN install -p $PREFIX -c conda-forge $NODE_SPEC   (or pick another: CONDA_ENV=<name>)"
  elif [ "$USE_EXISTING" = 1 ]; then
    echo "$TAG USE_EXISTING=1 but there is no env at $PREFIX. Existing envs:" >&2; "$CONDA_BIN" env list | sed 's/^/        /' >&2
    die "Pick one: make run CONDA_ENV=<name> USE_EXISTING=1   (or USE_CURRENT=1 for the node on PATH; drop USE_EXISTING to create '$CONDA_ENV')"
  else
    echo "$TAG creating the conda env at $PREFIX with $NODE_SPEC ..."
    "$CONDA_BIN" create -y -p "$PREFIX" --override-channels -c conda-forge "$NODE_SPEC"
    [ -x "$NODE_EXE" ] || die "no node was created at $PREFIX"
  fi
fi

# ── 2. node >= 18.17 ─────────────────────────────────────────────────────────
v=$("$NODE_EXE" --version 2>/dev/null || true); v=${v#v}; major=${v%%.*}; rest=${v#*.}; minor=${rest%%.*}
case "$major$minor" in ''|*[!0-9]*) die "cannot read the version of $NODE_EXE (got '$v')" ;; esac
if [ "$major" -lt "$MIN_MAJOR" ] || { [ "$major" -eq "$MIN_MAJOR" ] && [ "$minor" -lt "$MIN_MINOR" ]; }; then
  die "node $v at $NODE_EXE is too old: Next 14 needs >= $MIN_MAJOR.$MIN_MINOR. Fix: make install (new conda env '$CONDA_ENV' with $NODE_SPEC), or CONDA_ENV=<name>, or $CONDA_BIN install -p $PREFIX -c conda-forge $NODE_SPEC"
fi

# ── 3. npm packages ──────────────────────────────────────────────────────────
NM=$ROOT/frontend/node_modules; LOCK=$ROOT/frontend/package-lock.json; need=0
if [ ! -e "$NM" ]; then need=1
elif [ -L "$NM" ]; then need=0
elif [ -f "$LOCK" ] && { [ ! -e "$NM/.package-lock.json" ] || [ "$LOCK" -nt "$NM/.package-lock.json" ]; }; then need=1; fi
if [ "$need" = 1 ]; then
  [ -x "$BIN_DIR/npm" ] || die "no npm next to $NODE_EXE"
  echo "$TAG npm install in frontend/ (node $v) ..."
  ( cd "$ROOT/frontend" && PATH="$BIN_DIR:$PATH" "$BIN_DIR/npm" install )
  touch "$NM/.package-lock.json"
else
  echo "$TAG env ready: node $v at $NODE_EXE, node_modules up to date"
fi
