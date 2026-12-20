#!/usr/bin/env bash
# Start, stop and check the local Clip Studio service (127.0.0.1:8765) and the local cloud Worker (127.0.0.1:8787).
#   bash scripts/clip.sh start [studio|worker|all] [--open]
#   bash scripts/clip.sh stop [studio|worker|all] [--force]
#   bash scripts/clip.sh restart|status|logs [studio|worker|all]
# Services run in the background; their output goes to .run/<name>.log (git-ignored).
set -euo pipefail
cd "$(dirname "$0")/.."
REPO=$(pwd)
RUN="$REPO/.run"
STUDIO_URL="http://127.0.0.1:8765"
WORKER_URL="http://127.0.0.1:8787"

usage() { sed -n '2,6p' "$0" | sed 's/^# \{0,1\}//'; exit "${1:-0}"; }

COMMAND="${1:-}"; [[ -n "$COMMAND" ]] || usage 1; shift
TARGET=studio; OPEN=0; FORCE=0
for arg in "$@"; do
  case "$arg" in
    studio|worker|all) TARGET=$arg ;;
    --open) OPEN=1 ;;
    --force) FORCE=1 ;;
    -h|--help) usage ;;
    *) echo "Unknown argument: $arg"; usage 1 ;;
  esac
done
case "$COMMAND" in start|stop|restart|status|logs) ;; -h|--help|help) usage ;; *) echo "Unknown command: $COMMAND"; usage 1 ;; esac

need() { command -v "$1" >/dev/null || { echo "$1 is required on PATH"; exit 1; }; }
need curl
mkdir -p "$RUN"

is_up() { curl -fsS --max-time 2 "$1" >/dev/null 2>&1; }
wait_up() { # url seconds
  for ((i = 0; i < $2; i++)); do is_up "$1" && return 0; sleep 1; done; return 1
}
wait_down() { # url seconds
  for ((i = 0; i < $2; i++)); do is_up "$1" || return 0; sleep 1; done; return 1
}
alive() { [[ -n "${1:-}" ]] && kill -0 "$1" 2>/dev/null; }
read_pid() { [[ -f "$RUN/$1.pid" ]] && cat "$RUN/$1.pid" || true; }
port_pid() { command -v lsof >/dev/null && lsof -nP -iTCP:"$1" -sTCP:LISTEN -t 2>/dev/null | head -n1 || true; }
tree() { # pid: the process and all its descendants
  local child
  echo "$1"
  for child in $(pgrep -P "$1" 2>/dev/null || true); do tree "$child"; done
}
kill_tree() { # pid: TERM the whole tree, then KILL whatever is left after 10 s
  local pids p i
  pids=$(tree "$1")
  kill -TERM $pids 2>/dev/null || true
  for ((i = 0; i < 10; i++)); do
    for p in $pids; do alive "$p" && break; p=""; done
    [[ -z "$p" ]] && return 0
    sleep 1
  done
  kill -KILL $pids 2>/dev/null || true
}
open_url() {
  if command -v open >/dev/null; then open "$1"; elif command -v xdg-open >/dev/null; then xdg-open "$1" >/dev/null 2>&1 & fi
}
health_field() { # json field
  sed -n "s/.*\"$2\": *\"\{0,1\}\([^\",}]*\).*/\1/p" <<<"$1" | head -n1
}

start_studio() {
  if is_up "$STUDIO_URL/health"; then
    echo "Clip Studio is already running: $(curl -fsS "$STUDIO_URL/health")"
  else
    need python3
    command -v ffmpeg >/dev/null || echo "FFmpeg not found: the editor renders in the browser; FFmpeg is only needed for the service renderer (old browsers, non-MP4 files)."
    [[ -x .venv/bin/python ]] || python3 -m venv .venv
    local stamp=.venv/.requirements-stamp
    if [[ ! -f "$stamp" || clip-studio/requirements.txt -nt "$stamp" ]]; then
      echo "Installing Clip Studio requirements..."
      .venv/bin/python -m pip install -q -r clip-studio/requirements.txt
      touch "$stamp"
    fi
    echo "Starting Clip Studio (log: .run/studio.log)..."
    (cd clip-studio; nohup ../.venv/bin/python -u app.py </dev/null >"$RUN/studio.log" 2>&1 & echo $! >"$RUN/studio.pid")
    if ! wait_up "$STUDIO_URL/health" 60; then
      echo "Clip Studio did not answer within 60 s. Last log lines:"; tail -n 20 "$RUN/studio.log"; exit 1
    fi
    echo "Clip Studio is running: $(curl -fsS "$STUDIO_URL/health")"
  fi
  echo "  Editor $STUDIO_URL/   Quiz $STUDIO_URL/quiz/"
  if [[ $OPEN == 1 ]]; then open_url "$STUDIO_URL/"; fi
}

stop_studio() {
  local health pid
  if ! health=$(curl -fsS --max-time 2 "$STUDIO_URL/health" 2>/dev/null); then
    echo "Clip Studio is not running."; rm -f "$RUN/studio.pid"; return 0
  fi
  pid=$(health_field "$health" pid); [[ -n "$pid" ]] || pid=$(read_pid studio); [[ -n "$pid" ]] || pid=$(port_pid 8765)
  local query=""; [[ $FORCE == 1 ]] && query="?force=1"
  local code
  code=$(curl -sS -o "$RUN/shutdown.json" -w '%{http_code}' -X POST -H 'X-Clip-Studio: shutdown' "$STUDIO_URL/shutdown$query" || true)
  if [[ $code == 409 ]]; then
    echo "A render or import is still running. Wait for it, or run: bash scripts/clip.sh stop --force"; exit 1
  fi
  if [[ $code == 200 ]] && wait_down "$STUDIO_URL/health" 15; then
    echo "Clip Studio stopped. Its temporary media session was removed."
  elif alive "$pid"; then
    # Services older than 0.12.0 have no /shutdown; stop the process directly.
    echo "Stopping Clip Studio process $pid..."
    kill -TERM "$pid" 2>/dev/null || true
    wait_down "$STUDIO_URL/health" 10 || kill -KILL "$pid" 2>/dev/null || true
    wait_down "$STUDIO_URL/health" 5 && echo "Clip Studio stopped." || { echo "Clip Studio is still answering on 8765."; exit 1; }
  else
    echo "Could not stop the service on 8765 (no process id found). Close it from its terminal."; exit 1
  fi
  rm -f "$RUN/studio.pid" "$RUN/shutdown.json"
}

start_worker() {
  if is_up "$WORKER_URL/api/health"; then
    echo "Cloud Worker is already running: $(curl -fsS "$WORKER_URL/api/health")"; return 0
  fi
  need node; need npm
  [[ -d cloud/node_modules ]] || (cd cloud && npm ci)
  if [[ ! -f cloud/.dev.vars ]]; then
    echo "Creating cloud/.dev.vars with local-only secrets (STUDIO_TOKEN=dev-token)."
    printf 'STUDIO_TOKEN=dev-token\nMEDIA_SECRET=%s\n' "$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')" >cloud/.dev.vars
  fi
  echo "Applying local D1 migrations..."
  (cd cloud && WRANGLER_SEND_METRICS=false npx wrangler d1 migrations apply DB --local >"$RUN/worker-migrations.log" 2>&1) \
    || { echo "Migrations failed:"; tail -n 20 "$RUN/worker-migrations.log"; exit 1; }
  echo "Starting the cloud Worker (log: .run/worker.log)..."
  (cd cloud && npm run assets >/dev/null) || { echo "Copying the player assets failed."; exit 1; }
  (cd cloud; WRANGLER_SEND_METRICS=false nohup npx wrangler dev --local --ip 127.0.0.1 --port 8787 </dev/null >"$RUN/worker.log" 2>&1 & echo $! >"$RUN/worker.pid")
  if ! wait_up "$WORKER_URL/api/health" 90; then
    echo "The Worker did not answer within 90 s. Last log lines:"; tail -n 20 "$RUN/worker.log"; exit 1
  fi
  echo "Cloud Worker is running: $WORKER_URL/  (local token: dev-token)"
}

stop_worker() {
  local pid; pid=$(read_pid worker)
  if ! alive "$pid"; then
    pid=$(port_pid 8787)
    if [[ -z "$pid" ]]; then
      is_up "$WORKER_URL/api/health" && { echo "Something answers on 8787 but no process id was found."; exit 1; }
      echo "Cloud Worker is not running."; rm -f "$RUN/worker.pid"; return 0
    fi
  fi
  echo "Stopping the cloud Worker (process $pid and its children)..."
  kill_tree "$pid"
  rm -f "$RUN/worker.pid"
  echo "Cloud Worker stopped."
}

status_studio() {
  if is_up "$STUDIO_URL/health"; then echo "Clip Studio: running  $(curl -fsS "$STUDIO_URL/health")"; else echo "Clip Studio: stopped"; fi
}
status_worker() {
  if is_up "$WORKER_URL/api/health"; then echo "Cloud Worker: running  $(curl -fsS "$WORKER_URL/api/health")"; else echo "Cloud Worker: stopped"; fi
}
logs() { # name
  if [[ -f "$RUN/$1.log" ]]; then echo "== .run/$1.log =="; tail -n 40 "$RUN/$1.log"; else echo "No log yet for $1 (only services started by this script write one)."; fi
}

each() { # verb
  case "$TARGET" in
    studio) "$1" studio ;;
    worker) "$1" worker ;;
    all) "$1" studio; "$1" worker ;;
  esac
}
do_start() { "start_$1"; }
do_stop() { "stop_$1"; }
do_status() { "status_$1"; }

case "$COMMAND" in
  start) each do_start ;;
  stop) each do_stop ;;
  restart) each do_stop; each do_start ;;
  status) each do_status ;;
  logs) each logs ;;
esac
