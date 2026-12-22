#!/usr/bin/env bash
# Update the existing Vave Ubuntu installation behind Nginx.
set -euo pipefail
cd "$(dirname "$0")"

name=vave-backend
stamp=$(date -u +%Y%m%d-%H%M%S)
saved="$HOME/.vave-previous"
docker_cmd() { sudo docker "$@"; }

check_server() {
  curl -fsS --max-time 5 --retry 5 --retry-connrefused --retry-delay 2 \
    -o /dev/null http://127.0.0.1:3000/
}

restore_previous() {
  local backup=$1
  [[ $backup == vave-backend-backup-* ]] || return 1
  docker_cmd container inspect "$backup" >/dev/null
  if docker_cmd container inspect "$name" >/dev/null 2>&1; then
    docker_cmd update --restart=no "$name"
    docker_cmd stop "$name"
    docker_cmd rename "$name" "$name-failed-$stamp"
  fi
  docker_cmd rename "$backup" "$name"
  docker_cmd update --restart unless-stopped "$name"
  docker_cmd start "$name"
  check_server
  echo "Previous version restored."
}

case ${1:-deploy} in
  rollback)
    [[ -s "$saved" ]] || { echo "No previous version saved." >&2; exit 1; }
    restore_previous "$(cat "$saved")"
    rm -f "$saved"
    exit 0
    ;;
  deploy) ;;
  *) echo "Expected deploy or rollback." >&2; exit 1 ;;
esac

echo "Checking the existing installation…"
sudo nginx -t
sudo systemctl is-active --quiet nginx
docker_cmd container inspect "$name" >/dev/null
image="$name:$(git rev-parse --short HEAD)"
docker_cmd build -t "$image" .

backup="$name-backup-$stamp"
envfile=$(mktemp)
switched=false
finish() {
  local status=$?
  rm -f "$envfile"
  if [[ $switched == true ]]; then
    echo "Deployment failed. Restoring the previous version." >&2
    restore_previous "$backup"
    exit 1
  fi
  exit "$status"
}
trap finish EXIT
docker_cmd inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$name" \
  | sed -nE '/^(TURN_URL|TURN_SECRET|ALLOW_APK)=/p' > "$envfile"

echo "Switching to the new version…"
docker_cmd rename "$name" "$backup"
switched=true
docker_cmd update --restart=no "$backup"
docker_cmd stop "$backup"
docker_cmd run -d --name "$name" --restart unless-stopped \
  -p 127.0.0.1:3000:3000 --env-file "$envfile" -e NODE_ENV=production "$image"
check_server
for asset in site-video.js video-data.js hls.js; do
  curl -fsSI --max-time 5 -o /dev/null "http://127.0.0.1:3000/$asset"
done
printf '%s\n' "$backup" > "$saved"
switched=false
echo "Vave is running. Open https://13.234.144.150/"
