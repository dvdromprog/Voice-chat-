#!/usr/bin/env bash
# Gamers Speak SFU installer for a fresh Debian/Ubuntu VPS.
#
#   sudo SFU_DOMAIN=sfu.example.com bash install.sh      # with HTTPS via Caddy
#   sudo bash install.sh                                 # http://<public-ip>:4443 only
#
# Environment:
#   SFU_DOMAIN   domain pointing at this server (optional, enables Caddy + WSS)
#   SFU_TOKEN    shared secret; generated when empty and printed at the end
#   SFU_EMAIL    e-mail for Let's Encrypt (optional)
#   SFU_PORT     local port for the node process (default 4443)
set -euo pipefail

SFU_DIR="/opt/gamers-speak-sfu"
REPO_URL="https://github.com/dvdromprog/Voice-chat-.git"
SERVICE="gs-sfu"
PORT="${SFU_PORT:-4443}"

if [ "$(id -u)" -ne 0 ]; then
  echo "Запустите от root: sudo bash install.sh" >&2
  exit 1
fi

echo "==> Пакеты"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq curl git ca-certificates >/dev/null

if ! command -v node >/dev/null 2>&1 || [ "$(node -v | tr -d 'v' | cut -d. -f1)" -lt 20 ]; then
  echo "==> Node.js 20"
  curl -fsSL https://deb.nodesource.com/setup_20.x -o /tmp/nodesetup.sh
  bash /tmp/nodesetup.sh >/dev/null
  apt-get install -y -qq nodejs >/dev/null
fi

echo "==> Публичный адрес сервера"
PUBLIC_IP="$(curl -fsS --max-time 8 https://api.ipify.org || true)"
if [ -z "$PUBLIC_IP" ]; then
  PUBLIC_IP="$(ip -4 route get 1.1.1.1 | awk '{print $7; exit}')"
fi
echo "    $PUBLIC_IP"

echo "==> Код SFU"
if [ -d "$SFU_DIR/.git" ]; then
  git -C "$SFU_DIR" pull --quiet --ff-only
elif [ -d "$(dirname "$0")/../.git" ] && [ -f "$(dirname "$0")/server.mjs" ]; then
  mkdir -p "$SFU_DIR"
  cp "$(dirname "$0")/server.mjs" "$(dirname "$0")/package.json" "$SFU_DIR/"
else
  git clone --quiet --depth 1 "$REPO_URL" /tmp/gs-src
  mkdir -p "$SFU_DIR"
  cp /tmp/gs-src/sfu/server.mjs /tmp/gs-src/sfu/package.json "$SFU_DIR/"
  rm -rf /tmp/gs-src
fi
cd "$SFU_DIR"
npm install --omit=dev --no-audit --no-fund >/dev/null

TOKEN="${SFU_TOKEN:-$(head -c 24 /dev/urandom | base64 | tr -d '/+=' | cut -c1-24)}"

echo "==> systemd"
cat > "/etc/systemd/system/${SERVICE}.service" <<UNIT
[Unit]
Description=Gamers Speak SFU
After=network.target

[Service]
WorkingDirectory=${SFU_DIR}
Environment=SFU_TOKEN=${TOKEN}
Environment=SFU_ANNOUNCED_IP=${PUBLIC_IP}
Environment=SFU_PORT=${PORT}
ExecStart=$(command -v node) server.mjs
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable --now "$SERVICE" >/dev/null
systemctl restart "$SERVICE"

echo "==> Firewall"
if command -v ufw >/dev/null 2>&1 && ufw status | grep -q "Status: active"; then
  ufw allow 80/tcp >/dev/null || true
  ufw allow 443/tcp >/dev/null || true
  ufw allow 40000:40100/udp >/dev/null || true
  ufw allow 40000:40100/tcp >/dev/null || true
fi

PUBLIC_URL="http://${PUBLIC_IP}:${PORT}"
if [ -n "${SFU_DOMAIN:-}" ]; then
  echo "==> Caddy + HTTPS для ${SFU_DOMAIN}"
  apt-get install -y -qq debian-keyring debian-archive-keyring apt-transport-https >/dev/null
  curl -fsSL https://dl.cloudsmith.io/public/caddy/stable/gpg.key -o /usr/share/keyrings/caddy.gpg
  curl -fsSL https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt -o /etc/apt/sources.list.d/caddy.list
  apt-get update -qq
  apt-get install -y -qq caddy >/dev/null
  {
    echo "${SFU_DOMAIN} {"
    [ -n "${SFU_EMAIL:-}" ] && echo "    tls ${SFU_EMAIL}"
    echo "    reverse_proxy 127.0.0.1:${PORT}"
    echo "}"
  } > /etc/caddy/Caddyfile
  systemctl reload caddy || systemctl restart caddy
  PUBLIC_URL="https://${SFU_DOMAIN}"
fi

sleep 2
HEALTH="$(curl -fsS --max-time 5 "http://127.0.0.1:${PORT}/health" || echo '{"ok":false}')"

cat <<DONE

============================================================
Адрес для приложения:  ${PUBLIC_URL}
Токен:                 ${TOKEN}

Health: ${HEALTH}
Статус: systemctl status ${SERVICE}
Логи:   journalctl -u ${SERVICE} -f
============================================================
Вставьте адрес и токен в приложении: Настройки → «Свой SFU» → «Проверить сервер».
DONE
