#!/bin/bash
# Oxiro backend launcher for macOS.
# Builds incrementally, starts the compiled server, and waits up to 60s for readiness.

set -u

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$SCRIPT_DIR" || exit 1

PORT="${PORT:-5001}"
BASE_URL="http://127.0.0.1:${PORT}"
READY_URL="${BASE_URL}/ready"
LIVE_URL="${BASE_URL}/health/live"
STARTUP_TIMEOUT=60
BUILD_TIMEOUT=180
LOG_DIR="${TMPDIR:-/tmp}/oxiro-backend-startup"
mkdir -p "$LOG_DIR" || exit 1
STAMP="$(date '+%Y%m%d-%H%M%S')"
BUILD_LOG="$LOG_DIR/build-${STAMP}.log"
SERVER_LOG="$LOG_DIR/server-${STAMP}.log"
SERVER_PID=""
TAIL_PID=""

say() { printf '\n[Oxiro] %s\n' "$*"; }

# Stop a process and its descendants without touching unrelated Node processes.
stop_tree() {
  local pid="$1"
  local children child i
  children="$(pgrep -P "$pid" 2>/dev/null || true)"
  for child in $children; do
    stop_tree "$child"
  done
  kill -TERM "$pid" 2>/dev/null || true
  i=0
  while kill -0 "$pid" 2>/dev/null && [ "$i" -lt 3 ]; do
    sleep 1
    i=$((i + 1))
  done
  if kill -0 "$pid" 2>/dev/null; then
    kill -KILL "$pid" 2>/dev/null || true
  fi
}

cleanup() {
  if [ -n "$TAIL_PID" ]; then
    kill "$TAIL_PID" 2>/dev/null || true
    TAIL_PID=""
  fi
  if [ -n "$SERVER_PID" ] && kill -0 "$SERVER_PID" 2>/dev/null; then
    say "Stopping the backend process started by this script..."
    stop_tree "$SERVER_PID"
    wait "$SERVER_PID" 2>/dev/null || true
  fi
}
trap cleanup INT TERM

if [ ! -f package.json ]; then
  say "ERROR: package.json not found. Run this script from the backend directory or place it there."
  exit 1
fi
if [ ! -x ./node_modules/.bin/tsc ]; then
  say "ERROR: backend dependencies are missing. Run 'npm install' in the backend directory first."
  exit 1
fi

say "Checking whether port ${PORT} is already occupied..."
LISTENER="$(lsof -nP -iTCP:"$PORT" -sTCP:LISTEN 2>/dev/null || true)"
if [ -n "$LISTENER" ]; then
  printf '%s\n' "$LISTENER"
  say "ERROR: Port ${PORT} already has a listener. I will not kill an unknown process. Stop the existing Oxiro backend explicitly, then retry."
  exit 1
fi

say "Building backend (incremental TypeScript build)..."
npm run build > "$BUILD_LOG" 2>&1 &
BUILD_PID=$!
ELAPSED=0
while kill -0 "$BUILD_PID" 2>/dev/null; do
  if [ "$ELAPSED" -ge "$BUILD_TIMEOUT" ]; then
    say "ERROR: Build exceeded ${BUILD_TIMEOUT}s. Stopping only the build process tree."
    stop_tree "$BUILD_PID"
    wait "$BUILD_PID" 2>/dev/null || true
    printf '\n===== BUILD LOG (last 100 lines) =====\n'
    tail -n 100 "$BUILD_LOG" 2>/dev/null || true
    say "Build timeout. Check memory pressure, TypeScript configuration, and the build log: $BUILD_LOG"
    exit 1
  fi
  sleep 1
  ELAPSED=$((ELAPSED + 1))
done
wait "$BUILD_PID"
BUILD_STATUS=$?
if [ "$BUILD_STATUS" -ne 0 ]; then
  say "ERROR: TypeScript build failed (exit code ${BUILD_STATUS})."
  printf '\n===== BUILD ERROR SUMMARY =====\n'
  grep -inE 'error|failed|exception|cannot find|not found' "$BUILD_LOG" | tail -n 60 || true
  printf '\n===== BUILD LOG (last 100 lines) =====\n'
  tail -n 100 "$BUILD_LOG" 2>/dev/null || true
  say "Fix the reported source/configuration error, then rerun this script. Full log: $BUILD_LOG"
  exit "$BUILD_STATUS"
fi
if [ ! -f dist/server.js ]; then
  say "ERROR: Build completed but dist/server.js is missing. Check tsconfig.json outDir/rootDir and the build log: $BUILD_LOG"
  tail -n 80 "$BUILD_LOG" 2>/dev/null || true
  exit 1
fi
say "Build succeeded. Starting compiled backend..."
node dist/server.js >> "$SERVER_LOG" 2>&1 &
SERVER_PID=$!
say "Backend process PID: ${SERVER_PID}"
say "Waiting up to ${STARTUP_TIMEOUT}s for ${READY_URL} ..."

ELAPSED=0
READY=0
while [ "$ELAPSED" -lt "$STARTUP_TIMEOUT" ]; do
  if ! kill -0 "$SERVER_PID" 2>/dev/null; then
    say "ERROR: Backend process exited before becoming ready."
    break
  fi
  HTTP_CODE="$(/usr/bin/curl -sS -o /dev/null -w '%{http_code}' --max-time 2 "$READY_URL" 2>/dev/null || true)"
  if [ "$HTTP_CODE" = "200" ]; then
    LIVE_CODE="$(/usr/bin/curl -sS -o /dev/null -w '%{http_code}' --max-time 2 "$LIVE_URL" 2>/dev/null || true)"
    if [ "$LIVE_CODE" = "200" ]; then
      READY=1
      break
    fi
  fi
  sleep 1
  ELAPSED=$((ELAPSED + 1))
done

if [ "$READY" -ne 1 ]; then
  say "ERROR: Backend did not pass readiness and liveness checks within ${STARTUP_TIMEOUT}s."
  printf '\n===== ERROR LINES =====\n'
  grep -inE 'error|failed|exception|ECONN|EADDRINUSE|timeout|aborted|fatal|unhandled|Mongo|Redis' "$SERVER_LOG" | tail -n 100 || true
  printf '\n===== SERVER LOG (last 160 lines) =====\n'
  tail -n 160 "$SERVER_LOG" 2>/dev/null || true
  printf '\n===== PROCESS =====\n'
  ps -ww -p "$SERVER_PID" -o pid,ppid,stat,%cpu,etime,command 2>/dev/null || true
  printf '\n===== PORT ${PORT} LISTENER =====\n'
  lsof -nP -iTCP:"$PORT" -sTCP:LISTEN 2>/dev/null || true
  say "Stopping the failed startup process so it cannot remain orphaned..."
  stop_tree "$SERVER_PID"
  wait "$SERVER_PID" 2>/dev/null || true
  SERVER_PID=""
  say "Diagnosis logs saved at: $SERVER_LOG"
  say "Build log saved at: $BUILD_LOG"
  say "This script rebuilt and retried from current source, but did not modify application code automatically. Use the exact error above to make a safe code/configuration fix."
  exit 1
fi

say "SUCCESS: Oxiro backend is READY and LIVE on port ${PORT}."
printf '\n===== STARTUP LOG =====\n'
tail -n 60 "$SERVER_LOG" 2>/dev/null || true
printf '\nHealth checks:\n'
printf '  READY: '; /usr/bin/curl -sS "$READY_URL"; printf '\n'
printf '  LIVE:  '; /usr/bin/curl -sS "$LIVE_URL"; printf '\n\n'
say "Backend is running in this terminal. Press Ctrl+C to stop it."
tail -n 0 -f "$SERVER_LOG" &
TAIL_PID=$!
wait "$SERVER_PID"
EXIT_CODE=$?
if [ -n "$TAIL_PID" ]; then kill "$TAIL_PID" 2>/dev/null || true; TAIL_PID=""; fi
SERVER_PID=""
say "Backend process exited with code ${EXIT_CODE}. Log: $SERVER_LOG"
exit "$EXIT_CODE"
 