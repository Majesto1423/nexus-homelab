#!/usr/bin/env bash
# Updates Nexus and restarts it; data/ and .env stay as they are.
set -euo pipefail

# all in one function: bash reads a script while it runs, and `git pull` may replace this very file
main() {
  # also works through a link such as /usr/local/bin/nexus-update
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
    # as the owner of the folder, or files owned by root block the next update without sudo
    su "$owner" -s /bin/sh -c 'git pull'
  else
    git pull
  fi

  echo "==> Lade die neue Version …"
  docker compose pull

  echo "==> Starte Nexus …"
  # --build only matters with docker-compose.build.yml
  if ! docker compose up -d --build --wait --wait-timeout 180; then
    echo "Nexus meldet sich nicht als bereit. Den Grund zeigt: docker compose logs --tail 50" >&2
    exit 1
  fi
  # Caddy reads its file only when it starts
  [ "$caddyfile" = "$(cksum caddy/Caddyfile)" ] || docker compose restart caddy

  docker image prune -f --filter label=org.opencontainers.image.source=https://github.com/Majesto1423/nexus-homelab >/dev/null || true

  version="$(docker compose exec -T homelab node -p 'require("/app/server/package.json").version')"
  echo
  echo "Fertig! Nexus läuft in Version $version."
  if grep -qsE '^NEXUS_VERSION=.*[0-9]' .env; then
    echo "In .env ist mit NEXUS_VERSION eine feste Version eingetragen, neuere werden damit nicht geladen."
  fi
}

main "$@"; exit
