#!/usr/bin/env bash
# Update the existing Vave Ubuntu installation behind Nginx.
set -euo pipefail
cd "$(dirname "$0")"

name=vave-backend
stamp=$(date -u +%Y%m%d-%H%M%S)
saved="$HOME/.vave-previous"
docker_cmd() { sudo docker "$@"; }

# Swap exists for this build only. Never change existing swap or /etc/fstab.
build_image() (
  set -euo pipefail
  local swapfile='' active=false available
  cleanup_swap() {
    if [[ -z "$swapfile" ]]; then return; fi
    if [[ "$active" == true ]] && ! sudo swapoff "$swapfile"; then
      echo "Temporary swap still active at $swapfile. See README for cleanup." >&2
      return
    fi
    sudo rm -- "$swapfile"
  }
  trap cleanup_swap EXIT
  if [[ "$1" == low-memory ]]; then
    free -h
    if (( $(awk '/^SwapFree:/ {print $2}' /proc/meminfo) < 1048576 )); then
      available=$(df -Pk /var | awk 'END {print $4}')
      if (( available < 2097152 )); then
        echo "Need 2 GiB free on /var for temporary swap and build space." >&2
        exit 1
      fi
      echo "Adding 1 GiB temporary swap for the Docker build…"
      swapfile=$(sudo mktemp /var/vave-build-swap.XXXXXXXX)
      sudo dd if=/dev/zero of="$swapfile" bs=1M count=1024 status=none
      sudo mkswap "$swapfile"
      sudo swapon "$swapfile"
      active=true
    fi
  fi
  docker_cmd build -t "$image" .
)

# Docker may accept TCP connections before Node is ready, then reset them.
# Retry every failed probe, including curl exit 56, for both startup and rollback.
check_server() {
  local path result attempt deadline=$((SECONDS + 30))
  echo "Waiting for Vave to respond…"
  for ((attempt = 1; attempt <= 30; attempt++)); do
    for path in "$@"; do
      if result=$(curl -sS --noproxy '*' --max-time 3 -o /dev/null -w '%{http_code}' \
          "http://127.0.0.1:3000$path" 2>&1); then
        [[ $result == 200 ]] || break
      else
        result="curl exit $? ${result%000}"
        break
      fi
    done
    if [[ $result == 200 ]]; then
      return 0
    fi
    if (( SECONDS >= deadline || attempt == 30 )); then
      break
    fi
    sleep 1
  done
  echo "Vave did not become ready. Last check for $path returned $result" >&2
  docker_cmd logs --tail 40 "$name" >&2 || true
  return 1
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
  check_server /
  echo "Previous version restored."
}

case ${1:-deploy} in
  rollback)
    [[ -s "$saved" ]] || { echo "No previous version saved." >&2; exit 1; }
    restore_previous "$(cat "$saved")"
    rm -f "$saved"
    exit 0
    ;;
  deploy|low-memory) ;;
  *) echo "Expected deploy, low-memory or rollback." >&2; exit 1 ;;
esac

echo "Checking the existing installation…"
sudo nginx -t
sudo systemctl is-active --quiet nginx
docker_cmd info >/dev/null
image="$name:$(git rev-parse --short HEAD)"
build_image "${1:-deploy}"
if ! docker_cmd container inspect "$name" >/dev/null 2>&1; then
  echo "Starting the first Vave container…"
  docker_cmd run -d --name "$name" --restart unless-stopped \
    -p 127.0.0.1:3000:3000 -e NODE_ENV=production "$image"
  check_server / /app.js /netflix.js /party-controls.js /site-video.js /video-data.js /hls.js /dash.js /mpegts.js /browser.js /vimeo.js /vimeo-sdk.js
  echo "Vave is running. Open https://13.234.144.150/"
  exit 0
fi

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
check_server / /app.js /netflix.js /party-controls.js /site-video.js /video-data.js /hls.js /dash.js /mpegts.js /browser.js /vimeo.js /vimeo-sdk.js
printf '%s\n' "$backup" > "$saved"
switched=false
echo "Vave is running. Open https://13.234.144.150/"
