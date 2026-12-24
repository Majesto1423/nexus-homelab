#!/usr/bin/env bash
# Installs Docker (if needed) and starts Nexus. Usage: sudo bash install.sh
set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
OWNER="${SUDO_USER:-$(id -un)}"

if [ "$(id -u)" -ne 0 ]; then
  echo "Bitte mit sudo ausführen: sudo bash $0" >&2
  exit 1
fi

if ! command -v docker >/dev/null 2>&1 || ! docker compose version >/dev/null 2>&1; then
  echo "==> Installiere Docker …"
  apt-get update
  if ! apt-get install -y docker.io docker-compose-v2; then
    echo "==> Ubuntu-Pakete nicht verfügbar, nutze das offizielle Docker-Installationsskript"
    curl -fsSL https://get.docker.com | sh
  fi
fi

systemctl enable --now docker
usermod -aG docker "$OWNER"

# Docker would create the folders as root, but the containers run as $OWNER
mkdir -p "$DIR/data/caddy"
chown -R "$OWNER": "$DIR/data"

cd "$DIR"
if [ ! -f .env ]; then
  sed -e "s/^PUID=.*/PUID=$(id -u "$OWNER")/" -e "s/^PGID=.*/PGID=$(id -g "$OWNER")/" .env.example > .env
  chown "$OWNER": .env
fi
echo "==> Lade Nexus …"
if ! grep -q '^COMPOSE_FILE=.*docker-compose.build.yml' .env && ! docker compose pull homelab; then
  echo "==> Kein fertiges Image für diesen Rechner, Nexus wird hier gebaut (dauert einige Minuten) …"
  echo "COMPOSE_FILE=docker-compose.yml:docker-compose.build.yml" >> .env
fi
docker compose up -d --build

IP="$(hostname -I | awk '{print $1}')"
PORT="$(sed -n 's/^NEXUS_PORT=//p' .env | tail -1)"
[ "${PORT:-80}" = 80 ] || IP="$IP:$PORT"
echo
echo "Fertig! Nexus läuft unter: http://$IP"
