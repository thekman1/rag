#!/usr/bin/env bash
# Start Milvus, the backend (FastAPI) and the frontend (Vite), then open the UI in the
# default browser. Press Ctrl+C to stop the backend and frontend (Milvus keeps running).
#
# Usage:   ./start.sh
# Options: NO_BROWSER=1 ./start.sh     don't open a browser
#          SKIP_MILVUS=1 ./start.sh    don't run `docker compose up -d`
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"

BACKEND_PORT=8000
FRONTEND_PORT=5173
BACKEND_URL="http://localhost:${BACKEND_PORT}"
FRONTEND_URL="http://localhost:${FRONTEND_PORT}"
LOG_DIR="$ROOT/logs"
mkdir -p "$LOG_DIR"

# --- Platform helpers ---------------------------------------------------------------
case "$(uname -s)" in
  MINGW*|MSYS*|CYGWIN*) IS_WIN=1 ;;
  *) IS_WIN=0 ;;
esac

# Node is often installed but missing from Git Bash's PATH on Windows.
if ! command -v node >/dev/null 2>&1 && [ -d "/c/Program Files/nodejs" ]; then
  export PATH="$PATH:/c/Program Files/nodejs"
fi

if [ "$IS_WIN" = 1 ]; then PY="$ROOT/.venv/Scripts/python.exe"; else PY="$ROOT/.venv/bin/python"; fi

open_browser() {
  if [ "$IS_WIN" = 1 ]; then start "" "$1"
  elif command -v open >/dev/null 2>&1; then open "$1"
  elif command -v xdg-open >/dev/null 2>&1; then xdg-open "$1" >/dev/null 2>&1
  else echo "Open $1 in your browser."; fi
}

# Stop whatever is listening on a port (the PIDs from `$!` are not reliable on Windows).
kill_port() {
  local port="$1" pid
  if [ "$IS_WIN" = 1 ]; then
    for pid in $(netstat -ano | grep ":${port} " | grep LISTENING | awk '{print $5}' | sort -u); do
      taskkill //PID "$pid" //T //F >/dev/null 2>&1 || true
    done
  else
    for pid in $(lsof -ti tcp:"$port" 2>/dev/null || true); do kill "$pid" 2>/dev/null || true; done
  fi
}

port_in_use() {
  if [ "$IS_WIN" = 1 ]; then netstat -ano | grep ":$1 " | grep -q LISTENING
  else lsof -ti tcp:"$1" >/dev/null 2>&1; fi
}

wait_for() { # url, label, timeout_seconds
  local url="$1" label="$2" timeout="$3" i=0
  printf "Waiting for %s" "$label"
  until curl -s -o /dev/null "$url"; do
    i=$((i + 1))
    if [ "$i" -ge "$timeout" ]; then echo; echo "ERROR: $label did not start in ${timeout}s. See $LOG_DIR/" >&2; exit 1; fi
    printf "."; sleep 1
  done
  echo " ready"
}

# --- Preflight ------------------------------------------------------------------------
[ -x "$PY" ] || { echo "ERROR: no virtualenv at .venv. Run: py -3.13 -m venv .venv && .venv/Scripts/pip install -r requirements.txt" >&2; exit 1; }
command -v node >/dev/null 2>&1 || { echo "ERROR: node not found on PATH." >&2; exit 1; }
[ -f .env ] || echo "WARNING: no .env found. Copy .env.example to .env and set OPENAI_API_KEY (queries need it)."
if [ ! -f frontend/.env ] && [ -f frontend/.env.example ]; then cp frontend/.env.example frontend/.env; fi
[ -d frontend/node_modules ] || { echo "Installing frontend dependencies..."; (cd frontend && npm install); }

for p in "$BACKEND_PORT" "$FRONTEND_PORT"; do
  if port_in_use "$p"; then echo "ERROR: port $p is already in use. Stop that process first." >&2; exit 1; fi
done

# --- Shutdown ---------------------------------------------------------------------------
cleanup() {
  echo; echo "Stopping backend and frontend..."
  kill_port "$BACKEND_PORT"; kill_port "$FRONTEND_PORT"
}
trap cleanup EXIT INT TERM

# --- Milvus -----------------------------------------------------------------------------
if [ "${SKIP_MILVUS:-0}" != 1 ]; then
  command -v docker >/dev/null 2>&1 || { echo "ERROR: docker not found (or set SKIP_MILVUS=1)." >&2; exit 1; }
  echo "Starting Milvus..."
  docker compose up -d
  wait_for "http://localhost:9091/healthz" "Milvus" 120
fi

# --- Backend ----------------------------------------------------------------------------
echo "Starting backend on $BACKEND_URL ..."
"$PY" -m uvicorn src.main:app --port "$BACKEND_PORT" >"$LOG_DIR/backend.log" 2>&1 &
# First start downloads models, so allow plenty of time.
wait_for "$BACKEND_URL/health" "backend (first run downloads models)" 300

# --- Frontend ---------------------------------------------------------------------------
echo "Starting frontend on $FRONTEND_URL ..."
(cd frontend && npm run dev -- --port "$FRONTEND_PORT" --strictPort >"$LOG_DIR/frontend.log" 2>&1) &
wait_for "$FRONTEND_URL" "frontend" 60

echo
echo "  Frontend: $FRONTEND_URL"
echo "  Backend:  $BACKEND_URL  (docs: $BACKEND_URL/docs)"
echo "  Logs:     $LOG_DIR/backend.log, $LOG_DIR/frontend.log"
echo "  Press Ctrl+C to stop."

[ "${NO_BROWSER:-0}" = 1 ] || open_browser "$FRONTEND_URL"

wait
