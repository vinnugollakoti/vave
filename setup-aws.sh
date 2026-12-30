#!/usr/bin/env bash
# First install on a dedicated Ubuntu EC2 instance. Re-running is safe
# after an interrupted install. Normal code updates use deploy.sh.
set -euo pipefail
cd "$(dirname "$0")"
ip=13.234.144.150
metadata=http://169.254.169.254/latest
token=$(curl --noproxy '*' -fsS --max-time 5 -X PUT "$metadata/api/token" \
  -H 'X-aws-ec2-metadata-token-ttl-seconds: 60') || {
  echo 'EC2 metadata unavailable. Check that IMDSv2 is enabled.' >&2
  exit 1
}
current=$(curl --noproxy '*' -fsS --max-time 5 "$metadata/meta-data/public-ipv4" \
  -H "X-aws-ec2-metadata-token: $token")
unset token
if [[ "$current" != "$ip" ]]; then
  echo "This instance reports $current. Associate $ip with this instance in EC2 first." >&2
  exit 1
fi
sudo apt-get update
sudo apt-get install -y docker.io nginx snapd ca-certificates
sudo systemctl enable --now docker nginx snapd.socket
sudo snap wait system seed.loaded
if ! sudo snap list certbot >/dev/null 2>&1; then
  sudo snap install --classic certbot
fi
site=/etc/nginx/conf.d/vave.conf
cert="/etc/letsencrypt/live/$ip"
sudo mkdir -p /var/www/vave/.well-known/acme-challenge
if ! sudo test -f "$site"; then
  sudo tee "$site" >/dev/null <<NGINX
server {
    listen 80;
    server_name $ip;
    location /.well-known/acme-challenge/ { root /var/www/vave; }
    location / { return 301 https://$ip\$request_uri; }
}
NGINX
fi
sudo nginx -t
sudo systemctl reload nginx
sudo mkdir -p /etc/letsencrypt/renewal-hooks/deploy
sudo tee /etc/letsencrypt/renewal-hooks/deploy/vave-nginx >/dev/null <<'HOOK'
#!/bin/sh
/usr/sbin/nginx -t && /usr/bin/systemctl reload nginx
HOOK
sudo chmod 755 /etc/letsencrypt/renewal-hooks/deploy/vave-nginx
sudo /snap/bin/certbot certonly --webroot -w /var/www/vave --preferred-profile shortlived \
  --ip-address "$ip" --cert-name "$ip" --keep-until-expiring
sudo test -s "$cert/fullchain.pem"
sudo test -s "$cert/privkey.pem"
if ! sudo grep -q 'listen 443 ssl' "$site"; then
  sudo tee -a "$site" >/dev/null <<NGINX
server {
    listen 443 ssl;
    server_name $ip;
    ssl_certificate $cert/fullchain.pem;
    ssl_certificate_key $cert/privkey.pem;
    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host \$http_host;
        proxy_set_header Upgrade \$http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header X-Forwarded-Proto https;
        proxy_read_timeout 3600s;
    }
}
NGINX
fi
sudo nginx -t
sudo systemctl reload nginx
bash deploy.sh
curl -fsS --resolve "$ip:443:127.0.0.1" "https://$ip/" -o /dev/null
sudo snap services certbot
echo "Local HTTPS check passed. Open https://$ip/ from another device."
