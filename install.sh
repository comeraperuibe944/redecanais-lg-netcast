#!/usr/bin/env bash
set -euo pipefail

APP_DIR="${APP_DIR:-$HOME/redecanais-lg-netcast}"
PORT="${PORT:-8740}"
REPO_URL="https://github.com/comeraperuibe944/redecanais-lg-netcast.git"
SERVICE_NAME="redecanais-netcast"
RUN_USER="${USER:-$(whoami)}"

echo "==> Verificando Node.js (>= 18)..."
if ! command -v node >/dev/null 2>&1; then
  echo "Erro: Node.js nao encontrado. Instale Node.js 18+ e rode novamente."
  exit 1
fi
NODE_BIN="$(command -v node)"
echo "Usando Node: $NODE_BIN ($($NODE_BIN -v))"

if [ -d "$APP_DIR/.git" ]; then
  echo "==> Atualizando repositorio em $APP_DIR..."
  git -C "$APP_DIR" pull --ff-only origin main
else
  echo "==> Clonando repositorio em $APP_DIR..."
  git clone "$REPO_URL" "$APP_DIR"
fi

echo "==> Criando servico systemd isolado ($SERVICE_NAME.service) na porta $PORT..."
echo "    (Nao altera Nginx, Caddy, firewall nem outros servicos existentes)"

SERVICE_FILE="/etc/systemd/system/${SERVICE_NAME}.service"
sudo tee "$SERVICE_FILE" >/dev/null <<EOF
[Unit]
Description=RedeCanais LG NetCast MSX Bridge (OTA)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=${RUN_USER}
WorkingDirectory=${APP_DIR}
Environment=PORT=${PORT}
Environment=HOST=0.0.0.0
Environment=OTA_ENABLED=true
ExecStart=${NODE_BIN} ${APP_DIR}/src/server.js
Restart=always
RestartSec=3
MemoryMax=128M
CPUQuota=25%
NoNewPrivileges=true

[Install]
WantedBy=multi-user.target
EOF

sudo systemctl daemon-reload
sudo systemctl enable "$SERVICE_NAME" >/dev/null
sudo systemctl restart "$SERVICE_NAME"

sleep 2
echo "==> Verificando saude do servico..."
if curl -fsS "http://127.0.0.1:${PORT}/health"; then
  echo ""
  echo "==> Pronto! Servico rodando na porta ${PORT}."
  echo "==> No Media Station X da TV LG, configure o Start Parameter como:"
  echo "    <IP_DA_VPS>:${PORT}"
  echo "==> Lembre de liberar a porta TCP ${PORT} no firewall (iptables/ufw e Oracle Cloud Security List) se ainda nao estiver aberta."
else
  echo "Aviso: o servico subiu mas nao respondeu em /health. Veja os logs com:"
  echo "  sudo journalctl -u ${SERVICE_NAME} -n 30 --no-pager"
  exit 1
fi
