#!/usr/bin/env bash
# Pull the latest code from GitHub and restart. Tender data and HTTPS certificates are kept (Docker volumes).
set -euo pipefail
cd "$(dirname "$0")/../.."
git pull --ff-only
cd deploy/oracle
sudo docker compose up -d --build
sudo docker image prune -f >/dev/null
echo "Updated. Logs: sudo docker compose logs -f app"
