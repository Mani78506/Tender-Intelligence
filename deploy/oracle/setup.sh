#!/usr/bin/env bash
# One-time setup on any Ubuntu 22.04/24.04 server in India (DigitalOcean Bangalore, AWS Lightsail Mumbai, Oracle Cloud).
# Run from the project folder:   bash deploy/oracle/setup.sh [your-domain]
# Without a domain the app is served at https://<server-ip>.sslip.io
set -euo pipefail
cd "$(dirname "$0")/../.."
ROOT="$(pwd)"

say() { printf '\n\033[1;34m== %s\033[0m\n' "$*"; }

say "1/6 Checking the government portals answer from this server"
for url in https://tender.apeprocurement.gov.in/ https://tender.telangana.gov.in/; do
  if out=$(curl -s -m 30 -o /dev/null -w '%{http_code} in %{time_total}s' "$url"); then
    echo "  OK   $url → $out"
  else
    echo "  FAIL $url → no answer in 30 s"
    echo "  This server's network is blocked by that portal. Continuing, but keep the office-PC relay for it."
  fi
done

say "2/6 Installing Docker (if missing)"
if ! command -v docker >/dev/null 2>&1; then
  curl -fsSL https://get.docker.com | sudo sh
  sudo usermod -aG docker "$USER" || true
fi

say "3/6 Opening ports 80 and 443 in the server firewall"
# Oracle's Ubuntu images block everything except SSH with an iptables REJECT rule. DigitalOcean / Lightsail
# images have no such rule (their firewall is in the provider's dashboard), so this step only acts when needed.
if sudo iptables -S INPUT 2>/dev/null | grep -q -- '-j REJECT'; then
  for port in 80 443; do
    sudo iptables -C INPUT -p tcp --dport "$port" -j ACCEPT 2>/dev/null || sudo iptables -I INPUT 1 -p tcp --dport "$port" -j ACCEPT
  done
  sudo DEBIAN_FRONTEND=noninteractive apt-get install -y iptables-persistent >/dev/null 2>&1 || true
  sudo netfilter-persistent save >/dev/null 2>&1 || true
  echo "  opened (Oracle-style firewall)"
else
  echo "  nothing to change here — make sure ports 80/443 are allowed in your provider's dashboard firewall"
fi
if command -v ufw >/dev/null 2>&1 && sudo ufw status 2>/dev/null | grep -q "Status: active"; then
  sudo ufw allow 80/tcp >/dev/null && sudo ufw allow 443/tcp >/dev/null && echo "  ufw: allowed 80/443"
fi

say "4/6 App settings (.env)"
if [ ! -f "$ROOT/.env" ]; then
  read -r -s -p "  Gemini API key (input hidden, Enter to skip): " key; echo
  token=$(head -c 24 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c 32)
  {
    echo "GEMINI_API_KEY=\"${key}\""
    echo "REFRESH_TOKEN=\"${token}\""
  } > "$ROOT/.env"
  chmod 600 "$ROOT/.env"
  echo "  .env created (REFRESH_TOKEN generated — use it as RELAY_TOKEN on the office PC)."
else
  echo "  .env already exists — kept."
fi

say "5/6 Web address"
if [ "${1:-}" != "" ]; then
  SITE="$1"
  echo "  Using your domain: $SITE (its DNS A record must point to this server)"
else
  IP=$(curl -s -m 10 https://api.ipify.org || true)
  [ -n "$IP" ] || { echo "  Could not detect the public IP — run again with your domain as the argument."; exit 1; }
  SITE="${IP//./-}.sslip.io"
  echo "  No domain given — using $SITE"
fi
echo "SITE_ADDRESS=$SITE" > "$ROOT/deploy/oracle/.env"

say "6/6 Building and starting (first build takes ~5–10 min)"
cd "$ROOT/deploy/oracle"
sudo docker compose up -d --build

say "Done"
echo "  App:    https://$SITE"
echo "  Health: https://$SITE/healthz"
echo "  Logs:   cd $ROOT/deploy/oracle && sudo docker compose logs -f app"
echo "  Update: bash $ROOT/deploy/oracle/update.sh"
