#!/usr/bin/env bash
# Starts an image with an empty data folder and checks it. Usage: bash .github/smoke-test.sh <image> [port]
set -euo pipefail
IMAGE="$1"
PORT="${2:-3000}"
NAME="nexus-smoke-$$"
DATA="$(mktemp -d)"
URL="http://127.0.0.1:$PORT"
cleanup() {
  echo "== Protokoll des Containers"
  docker logs "$NAME" 2>&1 | tail -40 || true
  docker rm -f "$NAME" >/dev/null 2>&1 || true
  rm -rf "$DATA"
}
trap cleanup EXIT

echo "== Werkzeuge im Image"
docker run --rm --entrypoint sh "$IMAGE" -c 'uname -m && node --version && tesseract --version | head -1 && pdftoppm -v 2>&1 | head -1 && ping -V | head -1 && tar --version | head -1'

docker run -d --name "$NAME" --user "$(id -u):$(id -g)" -p "127.0.0.1:$PORT:3000" -v "$DATA:/data" "$IMAGE" >/dev/null
for _ in $(seq 1 30); do
  curl -fsS "$URL/api/health" >/dev/null 2>&1 && break
  sleep 1
done

echo "== Health"
curl -fsS "$URL/api/health" | tee /dev/stderr | grep -q '"status":"ok"'
echo
echo "== Neue Installation"
curl -fsS "$URL/api/auth/status" | tee /dev/stderr | grep -q '"setupRequired":true'
echo
echo "== Startseite mit Content-Security-Policy"
curl -fsS -D - -o "$DATA/index.html" "$URL/" | grep -i '^content-security-policy:' | cut -c1-80
asset="$(grep -o 'src="/assets/[^"]*\.js"' "$DATA/index.html" | head -1 | cut -d'"' -f2)"
echo "== Skript der Oberfläche: $asset"
test -n "$asset"
curl -fsS -o /dev/null "$URL$asset"
echo "== Unbekannte API-Adresse ohne Anmeldung"
test "$(curl -s -o /dev/null -w '%{http_code}' "$URL/api/gibt-es-nicht")" = 401

echo "== Sauber herunterfahren"
start=$(date +%s)
docker stop "$NAME" >/dev/null
took=$(( $(date +%s) - start ))
code="$(docker inspect -f '{{.State.ExitCode}}' "$NAME")"
echo "Exit-Code $code nach $took s"
test "$code" = 0
test "$took" -lt 10
if find "$DATA" -name '*.db-wal' | grep -q .; then
  echo "Datenbank nicht sauber geschlossen" >&2
  exit 1
fi
echo "ALLES OK"
