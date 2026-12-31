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
sudo apt-get install -y docker.io nginx ca-certificates
sudo systemctl enable --now docker nginx

# Preserve existing Snap installations. A fresh host must not depend on
# Snap Store availability, including when a core24 download was interrupted.
certbot=/opt/vave-certbot/bin/certbot
if ! sudo test -x "$certbot" && sudo test -x /snap/bin/certbot; then
  certbot=/snap/bin/certbot
else
  sudo apt-get install -y python3-venv
  sudo python3 -m venv /opt/vave-certbot
  sudo /opt/vave-certbot/bin/python -m pip install --retries 5 --upgrade 'certbot>=5.4'
  sudo tee /etc/systemd/system/vave-certbot.service >/dev/null <<'UNIT'
[Unit]
Description=Renew Vave HTTPS certificate
After=network-online.target nginx.service
[Service]
Type=oneshot
ExecStart=/opt/vave-certbot/bin/certbot renew --quiet --cert-name 13.234.144.150
UNIT
  sudo tee /etc/systemd/system/vave-certbot.timer >/dev/null <<'UNIT'
[Unit]
Description=Check Vave certificate twice daily
[Timer]
OnCalendar=*-*-* 00,12:00:00
RandomizedDelaySec=30m
Persistent=true
[Install]
WantedBy=timers.target
UNIT
  sudo systemctl daemon-reload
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
sudo "$certbot" certonly --webroot -w /var/www/vave --preferred-profile shortlived \
  --ip-address "$ip" --cert-name "$ip" --keep-until-expiring
sudo test -s "$cert/fullchain.pem"
sudo test -s "$cert/privkey.pem"
if [[ "$certbot" == /opt/* ]]; then
  sudo systemctl enable --now vave-certbot.timer
  sudo systemctl is-active vave-certbot.timer
else
  sudo snap services certbot
fi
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
echo "Local HTTPS check passed. Open https://$ip/ from another device."
