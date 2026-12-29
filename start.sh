#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"
PORT="${PORT:-8000}"
URL="http://127.0.0.1:${PORT}/"

if ! command -v python3 >/dev/null 2>&1; then
  echo "Python 3 не найден. Откройте index.html напрямую в браузере."
  exit 1
fi

echo "Котоба запускается: ${URL}"
echo "Остановить сервер: Ctrl+C"

python3 -m http.server "$PORT" --bind 127.0.0.1 >/dev/null 2>&1 &
SERVER_PID=$!

cleanup() {
  kill "$SERVER_PID" 2>/dev/null || true
}
trap cleanup EXIT INT TERM

sleep 0.6
if ! kill -0 "$SERVER_PID" 2>/dev/null; then
  echo "Не удалось запустить сервер: возможно, порт ${PORT} уже занят."
  echo "Попробуйте другой порт: PORT=8080 bash start.sh"
  exit 1
fi

if [[ "${NO_OPEN:-0}" == "1" ]]; then
  echo "Откройте в браузере: ${URL}"
elif command -v xdg-open >/dev/null 2>&1; then
  xdg-open "$URL" >/dev/null 2>&1 || true
elif command -v open >/dev/null 2>&1; then
  open "$URL" >/dev/null 2>&1 || true
else
  echo "Откройте в браузере: ${URL}"
fi

wait "$SERVER_PID"
