#!/usr/bin/env bash
# Bash-only test of `make run` / scripts/ensure_env.sh / scripts/dev_server.sh. No node, no conda, no network:
# a fake conda / node / npm on PATH log what they are asked to do, and everything runs in a copy under a temp dir.
#   bash scripts/test_make_run.sh
set -u
HERE=$(cd "$(dirname "$0")/.." && pwd)
T=$(mktemp -d "${TMPDIR:-/tmp}/robotapp_make_run.XXXXXX")
trap 'kill $(jobs -p) 2>/dev/null; true' EXIT
R=$T/repo; BASE=$T/conda; LOG=$T/log; FAKEBIN=$T/fakebin; CUR=$T/cur
mkdir -p "$R/scripts" "$R/frontend" "$BASE/envs/other/bin" "$FAKEBIN" "$CUR/bin"
cp "$HERE/Makefile" "$R/"
cp "$HERE"/scripts/ensure_env.sh "$HERE"/scripts/dev_server.sh "$R/scripts/" 2>/dev/null
echo '{}' > "$R/frontend/package-lock.json"

# fake node + npm, written into the env's bin by the fake `conda create` (and used as the "current" node in $CUR)
mk_node() { # dir
  mkdir -p "$1"
  printf '#!/bin/sh\necho "${FAKE_NODE_VERSION:-v20.11.0}"\n' > "$1/node"
  printf '#!/bin/sh\necho "npm $* in $(pwd)" >> "$FAKE_LOG"\nmkdir -p node_modules && : > node_modules/.package-lock.json\n' > "$1/npm"
  chmod +x "$1/node" "$1/npm"
}
cat > "$FAKEBIN/conda" <<'EOF'
#!/bin/sh
case "$1 $2" in
  "info --base") echo "$FAKE_BASE" ;;
  "env list") echo "# conda environments:"; echo "base  $FAKE_BASE"; for d in "$FAKE_BASE"/envs/*; do echo "$(basename "$d")  $d"; done ;;
  "create -y") echo "conda $*" >> "$FAKE_LOG"; p=""; for a in "$@"; do [ "$prev" = "-p" ] && p=$a; prev=$a; done
               . "$FAKE_MK"; mk_node "$p/bin" ;;
  *) echo "conda $*" >> "$FAKE_LOG" ;;
esac
EOF
chmod +x "$FAKEBIN/conda"
declare -f mk_node > "$T/mk.sh"
mk_node "$CUR/bin"
export FAKE_LOG=$LOG FAKE_BASE=$BASE FAKE_MK=$T/mk.sh
: > "$LOG"

PASS=0; FAIL=0
ok()  { PASS=$((PASS+1)); echo "ok   - $1"; }
bad() { FAIL=$((FAIL+1)); echo "FAIL - $1"; [ -n "${2:-}" ] && echo "$2" | sed 's/^/         /'; }
has() { grep -qF -- "$2" <<<"$1"; }
t()   { # name, output, must-contain
  if has "$2" "$3"; then ok "$1"; else bad "$1 (missing: $3)" "$2"; fi; }
tn()  { # name, output, must-not-contain
  if has "$2" "$3"; then bad "$1 (found: $3)" "$2"; else ok "$1"; fi; }
mk()  { make -n -C "$R" "$@" 2>&1; }
ens() { # run ensure_env.sh in the copy with a clean env; args = VAR=value ...
  env -i HOME="$T" PATH="$FAKEBIN:/usr/bin:/bin" FAKE_LOG="$LOG" FAKE_BASE="$BASE" FAKE_MK="$T/mk.sh" "$@" bash "$R/scripts/ensure_env.sh" ensure 2>&1; }
reset() { : > "$LOG"; rm -rf "$BASE/envs/rapp" "$BASE/envs/foo" "$R/frontend/node_modules"; }

# ---- make -n: the shape of `make run` ----
D=$(mk run)
t  "default run: ensure-env step"        "$D" "scripts/ensure_env.sh ensure"
t  "default run: stop step on 3007"      "$D" "scripts/dev_server.sh stop 3007"
t  "default run: next dev -p 3007"       "$D" "next dev -p 3007"
a=$(grep -n 'ensure_env.sh ensure' <<<"$D" | head -1 | cut -d: -f1); b=$(grep -n 'dev_server.sh stop' <<<"$D" | head -1 | cut -d: -f1)
c=$(grep -n 'next dev -p' <<<"$D" | head -1 | cut -d: -f1)
if [ -n "$a" ] && [ -n "$b" ] && [ -n "$c" ] && [ "$a" -lt "$b" ] && [ "$b" -lt "$c" ]; then ok "order: ensure-env, stop, start"; else bad "order: ensure-env, stop, start ($a $b $c)" "$D"; fi
D=$(mk run AUTO_INSTALL=0)
tn "AUTO_INSTALL=0 drops ensure-env"     "$D" "ensure_env.sh ensure"
t  "AUTO_INSTALL=0 still starts next"    "$D" "next dev -p 3007"
D=$(mk run RESTART=0)
tn "RESTART=0 drops the stop step"       "$D" "dev_server.sh stop"
t  "RESTART=0 keeps ensure-env"          "$D" "scripts/ensure_env.sh ensure"
t  "RESTART=0 still starts next"         "$D" "next dev -p 3007"
D=$(mk run PORT=3010)
t  "PORT=3010 changes next port"         "$D" "next dev -p 3010"
t  "PORT=3010 changes stop port"         "$D" "dev_server.sh stop 3010"
tn "PORT=3010 leaves no 3007"            "$D" "3007"
if [ "$(mk run)" = "$(mk run-frontend)" ]; then ok "run-frontend equals run"; else bad "run-frontend equals run"; fi
t  "terminate uses the pid-file stop"    "$(mk terminate)" "dev_server.sh stop 3007"
tn "terminate no longer fuser -k"        "$(mk terminate)" "fuser"
t  "lint depends on ensure-env"          "$(mk lint)" "scripts/ensure_env.sh ensure"
tn "lint AUTO_INSTALL=0: no ensure-env"  "$(mk lint AUTO_INSTALL=0)" "ensure_env.sh ensure"

# ---- make -n: status / logs / help (no ensure-env: they only read state) ----
t  "status uses dev_server.sh status"    "$(mk status)" "dev_server.sh status 3007"
t  "status follows PORT"                 "$(mk status PORT=3010)" "dev_server.sh status 3010"
tn "status never runs ensure-env"        "$(mk status)" "ensure_env.sh"
t  "logs uses dev_server.sh logs"        "$(mk logs PORT=3010)" "dev_server.sh logs 3010"
t  "help prints the Makefile header"     "$(make -C "$R" help 2>&1)" "make status"
t  "help lists the variables"            "$(make -C "$R" help 2>&1)" "AUTO_INSTALL=0"
tn "help does not print recipes"         "$(make -C "$R" help 2>&1)" "SHELL :="

# ---- ensure_env.sh with fake conda / npm ----
reset; O=$(ens); rc=$?
t  "default: creates env 'rapp' with nodejs=20" "$(cat "$LOG")" "conda create -y -p $BASE/envs/rapp --override-channels -c conda-forge nodejs=20"
t  "default: npm install ran in frontend"       "$(cat "$LOG")" "npm install in $R/frontend"
n1=$(wc -l < "$LOG"); O=$(ens); n2=$(wc -l < "$LOG")
[ "$n1" = "$n2" ] && ok "second run is idempotent (nothing created, no npm)" || bad "second run is idempotent" "$(cat "$LOG")"
touch -d '2001-01-01' "$R/frontend/node_modules/.package-lock.json"; ens >/dev/null
[ "$(grep -c 'npm install' "$LOG")" = 2 ] && ok "newer package-lock.json triggers npm install" || bad "newer package-lock.json triggers npm install" "$(cat "$LOG")"
reset; ens CONDA_ENV=foo >/dev/null
t  "CONDA_ENV=foo targets envs/foo"      "$(cat "$LOG")" "create -y -p $BASE/envs/foo"
reset; ens ENV_PREFIX="$T/elsewhere" >/dev/null
t  "ENV_PREFIX=<path> targets that path" "$(cat "$LOG")" "create -y -p $T/elsewhere"
reset; O=$(ens USE_EXISTING=1 CONDA_ENV=nope); rc=$?
[ "$rc" != 0 ] && ok "USE_EXISTING=1 on a missing env fails" || bad "USE_EXISTING=1 on a missing env fails" "$O"
t  "USE_EXISTING=1 lists the envs"       "$O" "other"
tn "USE_EXISTING=1 creates nothing"      "$(cat "$LOG")" "create"
reset; ens USE_CURRENT=1 PATH="$CUR/bin:$FAKEBIN:/usr/bin:/bin" >/dev/null; rc=$?
[ "$rc" = 0 ] && ok "USE_CURRENT=1 succeeds with the node on PATH" || bad "USE_CURRENT=1 succeeds" "$(cat "$LOG")"
tn "USE_CURRENT=1 never creates an env"  "$(cat "$LOG")" "create"
t  "USE_CURRENT=1 npm install from that node" "$(cat "$LOG")" "npm install in $R/frontend"
reset; ens NODE="$CUR/bin/node" >/dev/null
tn "NODE=<path> never creates an env"    "$(cat "$LOG")" "create"
t  "NODE=<path> installs with that npm"  "$(cat "$LOG")" "npm install"
reset; O=$(ens USE_CURRENT=1 PATH="$CUR/bin:$FAKEBIN:/usr/bin:/bin" FAKE_NODE_VERSION=v16.20.0); rc=$?
[ "$rc" != 0 ] && ok "node 16 is refused" || bad "node 16 is refused" "$O"
t  "too-old message names 18.17 and a fix" "$O" "18.17"
t  "too-old message says how to fix"     "$O" "nodejs=20"
reset; O=$(ens ENV_PREFIX="$BASE"); rc=$?
[ "$rc" != 0 ] && has "$O" FORCE=1 && ok "conda base refused without FORCE=1" || bad "conda base refused without FORCE=1" "$O"
tn "conda base: nothing created"         "$(cat "$LOG")" "create"
reset; B=$(env -i PATH="$FAKEBIN:/usr/bin:/bin" FAKE_BASE="$BASE" FAKE_LOG="$LOG" FAKE_MK="$T/mk.sh" bash "$R/scripts/ensure_env.sh" bin 2>&1)
[ "$B" = "" ] && ok "bin prints nothing (no PATH change) when the env does not exist" || bad "bin before the env exists" "$B"
ens >/dev/null
B=$(env -i PATH="$FAKEBIN:/usr/bin:/bin" FAKE_BASE="$BASE" FAKE_LOG="$LOG" FAKE_MK="$T/mk.sh" bash "$R/scripts/ensure_env.sh" bin 2>&1)
[ "$B" = "$BASE/envs/rapp/bin:" ] && ok "bin prints the env's bin dir with a trailing colon" || bad "bin prints the env's bin dir" "$B"

# ---- dev_server.sh: pid file, own vs foreign process (needs python3 + a port tool) ----
PORT=$((20000 + $$ % 20000))
if command -v python3 >/dev/null && { command -v ss >/dev/null || command -v lsof >/dev/null; }; then
  DS=$R/scripts/dev_server.sh
  listen() { exec python3 -c "import http.server,socketserver;socketserver.TCPServer.allow_reuse_address=True;http.server.HTTPServer(('127.0.0.1',$PORT),http.server.BaseHTTPRequestHandler).serve_forever()"; }
  # foreign: a listener not started through `start` -> reported, never killed
  listen & FP=$!; sleep 1
  O=$(bash "$DS" stop "$PORT" 2>&1); rc=$?
  if [ "$rc" != 0 ] && kill -0 "$FP" 2>/dev/null; then ok "foreign process on the port: error, left alive"; else bad "foreign process on the port: error, left alive" "$O"; fi
  O2=$(bash "$DS" start "$PORT" true 2>&1); rc=$?
  [ "$rc" != 0 ] && [ ! -e "$R/.run.$PORT.pid" ] && ok "start on a busy port: error, no pid file" || bad "start on a busy port" "$O2"
  kill "$FP" 2>/dev/null; wait "$FP" 2>/dev/null; sleep 1
  # own: start writes the pid file and execs, stop kills exactly it
  ( bash "$DS" start "$PORT" python3 -c "import http.server,socketserver;socketserver.TCPServer.allow_reuse_address=True;http.server.HTTPServer(('127.0.0.1',$PORT),http.server.BaseHTTPRequestHandler).serve_forever()" ) &
  sleep 1.5
  P=$(cat "$R/.run.$PORT.pid" 2>/dev/null)
  [ -n "$P" ] && kill -0 "$P" 2>/dev/null && ok "start writes .run.PORT.pid with a live pid" || bad "start writes the pid file" "pid=$P"
  O=$(bash "$DS" stop "$PORT" 2>&1); rc=$?
  sleep 0.5
  [ "$rc" = 0 ] && ! kill -0 "$P" 2>/dev/null && ok "stop kills the pid from the file" || bad "stop kills the pid from the file" "$O"
  [ ! -e "$R/.run.$PORT.pid" ] && ok "stop removes the pid file" || bad "stop removes the pid file"
  O=$(bash "$DS" stop "$PORT" 2>&1); [ $? = 0 ] && ok "stop on a free port is a no-op" || bad "stop on a free port" "$O"
  # status: not running -> ours (pid + HTTP code) -> foreign, never killed; logs: the start writes run/dev-PORT.log
  O=$(bash "$DS" status "$PORT" 2>&1); rc=$?
  [ "$rc" = 0 ] && has "$O" "not running" && ok "status on a free port: not running" || bad "status on a free port" "$O"
  ( bash "$DS" start "$PORT" python3 -c "import sys;print('hello-log');sys.stdout.flush();import http.server,socketserver;socketserver.TCPServer.allow_reuse_address=True;http.server.HTTPServer(('127.0.0.1',$PORT),http.server.BaseHTTPRequestHandler).serve_forever()" ) &
  sleep 1.5
  P=$(cat "$R/.run.$PORT.pid" 2>/dev/null)
  O=$(bash "$DS" status "$PORT" 2>&1)
  t  "status of our server: running + its pid" "$O" "running (pid $P"
  t  "status shows an HTTP code"           "$O" "HTTP "
  [ -s "$R/run/dev-$PORT.log" ] && has "$(cat "$R/run/dev-$PORT.log")" hello-log && ok "start writes run/dev-PORT.log" || bad "start writes run/dev-PORT.log" "$(ls "$R/run" 2>&1)"
  O=$(timeout 3 bash "$DS" logs "$PORT" 2>&1)
  t  "logs tails the dev server log"       "$O" "hello-log"
  bash "$DS" stop "$PORT" >/dev/null 2>&1; sleep 0.5
  listen & FP=$!; sleep 1
  O=$(bash "$DS" status "$PORT" 2>&1)
  t  "status of a foreign listener says so" "$O" "not our dev server"
  kill -0 "$FP" 2>/dev/null && ok "status never kills the foreign process" || bad "status never kills the foreign process"
  kill "$FP" 2>/dev/null; wait "$FP" 2>/dev/null
else
  echo "skip - dev_server.sh pid tests need python3 and ss or lsof"
fi

echo "---- $PASS passed, $FAIL failed"
rm -rf "$T"
[ "$FAIL" = 0 ]
