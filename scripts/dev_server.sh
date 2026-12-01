#!/usr/bin/env bash
# scripts/dev_server.sh stop|start PORT [cmd...]   restart of the dev server by pid file (.run.PORT.pid)
#   start PORT cmd...  only when the port is free: write the pid of THIS process into the pid file, then exec cmd
#                      (so the pid is the dev server's own); a busy port is reported and nothing is written
#   stop PORT          kill only the pid in the pid file and its direct children (next dev spawns workers):
#                      SIGTERM, wait 3 s, SIGKILL. A process on the port that is not that one is reported and
#                      the exit status is 1: it is never killed. Port already free: nothing to do.
set -u
CMD=${1:-}; PORT=${2:-}; ROOT=$(cd "$(dirname "$0")/.." && pwd)
PIDFILE=$ROOT/.run.$PORT.pid; TAG="[robotapp]"
[ -n "$PORT" ] && [ "${CMD}" = start -o "${CMD}" = stop ] || { echo "usage: dev_server.sh stop|start PORT [cmd...]"; exit 2; }

pids_on_port() {   # lsof -> fuser -> ss -> netstat (a slim container may have only some of them)
  local p="" tool=0
  if command -v lsof >/dev/null 2>&1; then tool=1; p=$(lsof -t -i tcp:"$PORT" -sTCP:LISTEN 2>/dev/null); fi
  if [ -z "$p" ] && command -v fuser >/dev/null 2>&1; then tool=1; p=$(fuser -n tcp "$PORT" 2>/dev/null | tr -cs '0-9' '\n' | grep -E '^[0-9]+$'); fi
  if [ -z "$p" ] && command -v ss >/dev/null 2>&1; then tool=1; p=$(ss -ltnpH "sport = :$PORT" 2>/dev/null | grep -o 'pid=[0-9]*' | cut -d= -f2 | sort -u); fi
  if [ -z "$p" ] && command -v netstat >/dev/null 2>&1; then tool=1; p=$(netstat -ltnp 2>/dev/null | awk -v port=":$PORT$" '$4 ~ port { split($7, a, "/"); if (a[1] ~ /^[0-9]+$/) print a[1] }' | sort -u); fi
  [ "$tool" = 1 ] || echo "$TAG no lsof/fuser/ss/netstat: cannot see who owns port $PORT" >&2
  echo "$p"
}

if [ "$CMD" = start ]; then
  shift 2; [ $# -gt 0 ] || { echo "usage: dev_server.sh start PORT cmd..."; exit 2; }
  busy=$(pids_on_port)
  if [ -n "$busy" ]; then echo "$TAG port $PORT is busy (PID $busy): not started. make run stops our own previous run by itself; anything else you stop yourself, or use PORT=<free port>."; exit 1; fi
  echo $$ > "$PIDFILE"
  exec "$@"
fi

# stop
own=""
if [ -s "$PIDFILE" ]; then
  p=$(cat "$PIDFILE"); case "$p" in ''|*[!0-9]*) p="" ;; esac
  if [ -n "$p" ] && kill -0 "$p" 2>/dev/null; then own="$p $(pgrep -P "$p" 2>/dev/null | tr '\n' ' ')"; fi
fi
owners=$(pids_on_port)
if [ -z "$owners" ]; then
  [ -e "$PIDFILE" ] && rm -f "$PIDFILE"
  echo "$TAG nothing listening on port $PORT"; exit 0
fi
for o in $owners; do
  case " $own " in *" $o "*) ;; *) echo "$TAG port $PORT is held by PID $o, which is not our dev server (pid file $PIDFILE: ${own:-none}). Not killing it: stop it yourself or use PORT=<free port>."; exit 1 ;; esac
done
echo "$TAG SIGTERM -> PID(s): $own"
kill -TERM $own 2>/dev/null || true
for i in 1 2 3; do sleep 1; [ -z "$(pids_on_port)" ] && break; done
if [ -n "$(pids_on_port)" ]; then echo "$TAG still alive after 3s, SIGKILL -> $own"; kill -KILL $own 2>/dev/null || true; sleep 1; fi
if [ -z "$(pids_on_port)" ]; then rm -f "$PIDFILE"; echo "$TAG port $PORT is free"; else echo "$TAG WARNING: port $PORT still occupied by: $(pids_on_port)"; exit 1; fi
