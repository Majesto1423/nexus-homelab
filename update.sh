#!/usr/bin/env bash
# Aktualisiert Nexus: holt die neue Version und startet sie. data/ und .env bleiben, wie sie sind.
# Aufruf: ./update.sh
set -euo pipefail

# All in one function: bash reads a script while it runs, and `git pull` may replace this very file.
main() {
  # readlink: also works through a link such as /usr/local/bin/nexus-update
  cd "$(dirname "$(readlink -f "$0")")"

  if ! docker version >/dev/null 2>&1; then
    echo "Docker antwortet nicht. Läuft es? Fehlen dir nur die Rechte, hilft: sudo $0" >&2
    exit 1
  fi

  local owner caddyfile version
  owner="$(stat -c %U .)"
  caddyfile="$(cksum caddy/Caddyfile)"

  echo "==> Hole die neuen Dateien von GitHub …"
  if [ "$(id -u)" -eq 0 ] && [ "$owner" != root ]; then
    # with sudo: fetch as the owner of the folder, or files owned by root block the next update without sudo
    su "$owner" -s /bin/sh -c 'git pull'
  else
    git pull
  fi

  echo "==> Lade die neue Version …"
  docker compose pull

  echo "==> Starte Nexus …"
  # --build does nothing with the finished image; with docker-compose.build.yml it builds the new version
  if ! docker compose up -d --build --wait --wait-timeout 180; then
    echo "Nexus meldet sich nicht als bereit. Den Grund zeigt: docker compose logs --tail 50" >&2
    exit 1
  fi
  # Caddy reads its file only when it starts
  [ "$caddyfile" = "$(cksum caddy/Caddyfile)" ] || docker compose restart caddy

  # the replaced images of Nexus (several hundred MB each), nothing from other projects
  docker image prune -f --filter label=org.opencontainers.image.source=https://github.com/Majesto1423/nexus-homelab >/dev/null || true

  version="$(docker compose exec -T homelab node -p 'require("/app/server/package.json").version')"
  echo
  echo "Fertig! Nexus läuft in Version $version."
  if grep -qsE '^NEXUS_VERSION=.*[0-9]' .env; then
    echo "In .env ist mit NEXUS_VERSION eine feste Version eingetragen, neuere werden damit nicht geladen."
  fi
}

main "$@"; exit
