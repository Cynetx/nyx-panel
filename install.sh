#!/bin/bash
# ==============================================================================
# 🛡️ Nyx Panel - One-Line Auto Installer by Cynet Security Team
# Tailored for Iran Anti-Censorship & National Internet Blackout Bypass
# ==============================================================================

set -euo pipefail

RED='\033[0;31m'
GREEN='\033[0;32m'
CYAN='\033[0;36m'
YELLOW='\033[1;33m'
PURPLE='\033[0;35m'
NC='\033[0m' # No Color

echo -e "${CYAN}====================================================${NC}"
echo -e "${PURPLE}"
echo "  ██████╗██╗   ██╗███╗   ██╗███████╗████████╗"
echo " ██╔════╝╚██╗ ██╔╝████╗  ██║██╔════╝╚══██╔══╝"
echo " ██║      ╚████╔╝ ██╔██╗ ██║█████╗     ██║   "
echo " ██║       ╚██╔╝  ██║╚██╗██║██╔══╝     ██║   "
echo " ╚██████╗   ██║   ██║ ╚████║███████╗   ██║   "
echo "  ╚═════╝   ╚═╝   ╚═╝  ╚═══╝╚══════╝   ╚═╝   "
echo -e "${NC}"
echo -e "${YELLOW}       🔥 CYNET SECURITY TEAM PRESENTS 🔥${NC}"
echo -e "${CYAN}       🚀 NYX PANEL v2.4 - THE POWER & CUSTOMIZATION UPDATE 🚀${NC}"
echo -e "${CYAN}====================================================${NC}"

# 1. Check Root Privileges
if [ "$EUID" -ne 0 ]; then
  echo -e "${RED}❌ Error: Please run as root (use sudo bash install.sh).${NC}"
  exit 1
fi

# 2. Interactive Credentials Setup (Admin Username, Password & Web Port)
if ( : </dev/tty ) 2>/dev/null; then
  echo -e "${YELLOW}🔑 Interactive Setup (Press Enter to use default values):${NC}"
  
  printf "${CYAN}👤 Admin Username [default: admin]: ${NC}" > /dev/tty 2>/dev/null || printf "👤 Admin Username [default: admin]: "
  read -r input_user < /dev/tty 2>/dev/null || read -r input_user || true
  ADMIN_USER=${input_user:-${ADMIN_USER:-admin}}

  printf "${CYAN}🔐 Admin Password [required]: ${NC}" > /dev/tty 2>/dev/null || printf "🔐 Admin Password [required]: "
  read -rs input_pass < /dev/tty 2>/dev/null || read -rs input_pass || true
  ADMIN_PASS=${input_pass:-${ADMIN_PASS:-}}

  printf "${CYAN}🌐 Web Panel Port [default: 3080]: ${NC}" > /dev/tty 2>/dev/null || printf "🌐 Web Panel Port [default: 3080]: "
  read -r input_port < /dev/tty 2>/dev/null || read -r input_port || true
  PANEL_PORT=${input_port:-${PORT:-3080}}
else
  ADMIN_USER=${ADMIN_USER:-admin}
  ADMIN_PASS=${ADMIN_PASS:-}
  PANEL_PORT=${PORT:-3080}
fi

if [[ ! "$ADMIN_USER" =~ ^[a-zA-Z0-9_.-]+$ || -z "$ADMIN_PASS" || "$ADMIN_PASS" == 'nyx2026!' || "$ADMIN_PASS" == *$'\n'* || "$ADMIN_PASS" == *"'"* || "$ADMIN_PASS" == *$'\r'* ]]; then
  echo "Supply an admin username and a unique password without single quotes or line breaks." >&2
  exit 1
fi
if [[ ! "$PANEL_PORT" =~ ^[1-9][0-9]{0,4}$ ]] || (( PANEL_PORT > 65535 )); then
  echo "Invalid panel port." >&2
  exit 1
fi

echo -e "${CYAN}----------------------------------------------------${NC}"
echo -e "${GREEN}✅ Configured Credentials & Port:${NC}"
echo -e "   👤 Username: ${CYAN}${ADMIN_USER}${NC}"
echo -e "   🌐 Fixed Port: ${CYAN}${PANEL_PORT}${NC}"
echo -e "${CYAN}----------------------------------------------------${NC}"

# 3. Check & Prepare System Dependencies
echo -e "${YELLOW}📦 Checking system dependencies...${NC}"
export DEBIAN_FRONTEND=noninteractive

if ! command -v git &> /dev/null; then
  (apt-get install -y --no-install-recommends git || yum install -y git || dnf install -y git) 2>/dev/null || true
fi

if ! command -v unzip &> /dev/null; then
  (apt-get install -y --no-install-recommends unzip || yum install -y unzip || dnf install -y unzip) 2>/dev/null || true
fi

if ! command -v node &> /dev/null; then
  echo -e "${YELLOW}🟢 Installing Node.js LTS...${NC}"
  (curl -fsSL https://deb.nodesource.com/setup_22.x | bash - && apt-get install -y --no-install-recommends nodejs) 2>/dev/null || true
fi

# 4. Setup Project Directory
INSTALL_DIR="/opt/nyx"
echo -e "${YELLOW}📂 Installing Nyx Panel to ${INSTALL_DIR}...${NC}"

cd /tmp

REPO_URL="https://github.com/Cynetx/nyx-panel.git"
if [ -d "$INSTALL_DIR/.git" ]; then
  git -C "$INSTALL_DIR" fetch "$REPO_URL" main
  git -C "$INSTALL_DIR" merge --ff-only FETCH_HEAD
else
  git clone --depth 1 "$REPO_URL" "$INSTALL_DIR"
fi

cd ${INSTALL_DIR}
rm -rf ${INSTALL_DIR}/frontend/dist ${INSTALL_DIR}/backend/dist

# 5. Install Backend Dependencies & Database Setup
echo -e "${YELLOW}⚙️ Building Backend Service & Database...${NC}"
cd ${INSTALL_DIR}/backend

install -m 600 /dev/null "${INSTALL_DIR}/backend/.env"
cat <<EOF > "${INSTALL_DIR}/backend/.env"
PORT=${PANEL_PORT}
ADMIN_USER=${ADMIN_USER}
ADMIN_PASS='${ADMIN_PASS}'
NODE_ENV=production
DATABASE_URL="file:./dev.db"
EOF

export DATABASE_URL="file:./dev.db"
export PORT=${PANEL_PORT}
export ADMIN_USER=${ADMIN_USER}
export ADMIN_PASS=${ADMIN_PASS}

# Clear any NODE_ENV override during build so dev tools always install
unset NODE_ENV

npm ci --include=dev
node ./node_modules/prisma/build/index.js generate || npx prisma generate
node ./node_modules/prisma/build/index.js db push || npx prisma db push
node ./node_modules/typescript/bin/tsc || npx tsc

if [ ! -f "${INSTALL_DIR}/backend/dist/index.js" ]; then
  echo -e "${RED}❌ Error: Backend compilation failed! Retrying build with npx tsc...${NC}"
  npx tsc || true
fi

# 6. Build Frontend Assets
echo -e "${YELLOW}🎨 Building Frontend Vue 3 Production App...${NC}"
cd ${INSTALL_DIR}/frontend
npm ci --include=dev
node ./node_modules/vite/bin/vite.js build || npx vite build

# Copy build to dist fallback inside backend
mkdir -p ${INSTALL_DIR}/backend/dist/public
cp -r ${INSTALL_DIR}/frontend/dist/* ${INSTALL_DIR}/backend/dist/public/ 2>/dev/null || true

# 7. Setup Systemd Service or Container Process Daemon
NODE_BIN=$(command -v node || echo "/usr/bin/node")

# Create CLI Manager (/usr/local/bin/nyx)
cat <<'EOFCLI' > /usr/local/bin/nyx
#!/bin/bash
INSTALL_DIR="/opt/nyx"
NODE_BIN=$(command -v node || echo "/usr/bin/node")

pid_file=/run/nyx-panel.pid
owned_pid() {
  [[ -r "$pid_file" ]] || return 1
  read -r panel_pid < "$pid_file"
  [[ "$panel_pid" =~ ^[0-9]+$ ]] && [[ "$(readlink "/proc/$panel_pid/cwd")" == "$INSTALL_DIR/backend" ]] &&
    tr '\0' '\n' < "/proc/$panel_pid/cmdline" | grep -Fxq "$INSTALL_DIR/backend/dist/index.js"
}
if [[ -d /run/systemd/system ]]; then
  case "${1:-}" in
    start|stop|restart|status) exec systemctl "$1" nyx ;;
    logs|log) exec journalctl -u nyx -f -n 50 ;;
  esac
else
  case "${1:-}" in
    start)
      owned_pid && exit 0
      cd "$INSTALL_DIR/backend" || exit 1
      nohup "$NODE_BIN" "$INSTALL_DIR/backend/dist/index.js" > /var/log/nyx.log 2>&1 </dev/null &
      echo "$!" > "$pid_file"
      exit 0 ;;
    stop)
      if owned_pid; then kill "$panel_pid" || exit 1; fi
      rm -f "$pid_file"
      exit 0 ;;
    restart) "$0" stop && sleep 1 && exec "$0" start ;;
    status) owned_pid ;;
    log|logs) exec tail -f /var/log/nyx.log ;;
    *) echo "Usage: nyx {start|stop|restart|status|logs}"; exit 1 ;;
  esac
fi
EOFCLI
chmod +x /usr/local/bin/nyx 2>/dev/null || true

HAS_SYSTEMD=0
if command -v systemctl &>/dev/null && [ -d /run/systemd/system ]; then
  HAS_SYSTEMD=1
fi

if [ "$HAS_SYSTEMD" -eq 1 ]; then
  echo -e "${YELLOW}🚀 Creating Systemd Service (nyx.service)...${NC}"
  cat <<EOF > /etc/systemd/system/nyx.service
[Unit]
Description=Nyx Panel Next-Gen Server Manager
After=network.target network-online.target
Wants=network-online.target

[Service]
Type=simple
User=root
WorkingDirectory=${INSTALL_DIR}/backend
ExecStart=${NODE_BIN} ${INSTALL_DIR}/backend/dist/index.js
Restart=always
RestartSec=3
SendSIGHUP=no
IgnoreSIGPIPE=true
KillMode=mixed
Environment=NODE_ENV=production
Environment=PORT=${PANEL_PORT}
EnvironmentFile=${INSTALL_DIR}/backend/.env
Environment=DATABASE_URL=file:./dev.db

[Install]
WantedBy=multi-user.target
EOF
  loginctl enable-linger root 2>/dev/null || true
fi

# Start the application
if [ "$HAS_SYSTEMD" -eq 1 ]; then
  systemctl daemon-reload
  systemctl enable nyx
  systemctl restart nyx
  sleep 2
  if ! systemctl is-active --quiet nyx; then
    echo -e "${RED}⚠️ Service nyx failed to start. Service logs:${NC}"
    journalctl -u nyx -n 15 --no-pager 2>/dev/null || true
    exit 1
  fi
else
  echo -e "${YELLOW}⚡ Container / Non-systemd environment detected (Codespaces/Docker). Starting daemon in background...${NC}"
  cd ${INSTALL_DIR}/backend
  /usr/local/bin/nyx restart
  sleep 2
fi

# Wait for both the panel API and the core to become ready.
ready=0
for attempt in {1..20}; do
  if curl --noproxy '*' -fsS --max-time 2 "http://127.0.0.1:${PANEL_PORT}/health" >/dev/null 2>&1; then
    ready=1
    break
  fi
  sleep 1
done
if [ "$ready" -ne 1 ]; then
  echo "Nyx or Xray did not become ready. Review the service logs with nyx logs." >&2
  exit 1
fi

# 8. Detect Host URL / IP
SERVER_IP=$(curl -fsS --max-time 5 https://api.ipify.org || hostname -I | awk '{print $1}')
PANEL_URL="http://${SERVER_IP}:${PANEL_PORT}"

# GitHub Codespaces Port Forwarding URL
if [ -n "${CODESPACE_NAME:-}" ] && [ -n "${GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN:-}" ]; then
  PANEL_URL="https://${CODESPACE_NAME}-${PANEL_PORT}.${GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN}"
fi

echo -e "${GREEN}====================================================${NC}"
echo -e "${GREEN}✅ Nyx Panel Successfully Installed & Started!${NC}"
echo -e "${GREEN}====================================================${NC}"
echo -e "${CYAN}🌐 Dashboard Web UI:${NC} ${YELLOW}${PANEL_URL}${NC}"
echo -e "${CYAN}👤 Admin Username:${NC}  ${YELLOW}${ADMIN_USER}${NC}"
echo -e "${CYAN}⚡ Default Inbound:${NC}  ${GREEN}VLESS REALITY Port 443 (Created Automatically)${NC}"
if [ "$HAS_SYSTEMD" -eq 1 ]; then
  echo -e "${CYAN}🔒 Status:${NC} Active & Systemd Enabled (nyx.service)"
else
  echo -e "${CYAN}🔒 Status:${NC} Active in Background Daemon (CLI: ${YELLOW}nyx status${NC})"
fi
echo -e "${CYAN}----------------------------------------------------${NC}"
echo -e "${YELLOW}💬 Cynet Security Team Support & Community:${NC}"
echo -e "   📢 ${CYAN}Telegram Channel:${NC} https://t.me/cynetx"
echo -e "   🌐 ${CYAN}Official Website:${NC} https://cynetx.ir"
echo -e "   🎥 ${CYAN}YouTube:${NC}          https://www.youtube.com/@cynetxir"
echo -e "${GREEN}====================================================${NC}"
if [ -n "${CODESPACES:-}" ]; then
  echo -e "${YELLOW}💡 Codespaces Tip:${NC} Open the ${CYAN}PORTS${NC} tab in the bottom bar, right click port ${CYAN}${PANEL_PORT}${NC} -> ${GREEN}Port Visibility -> Public${NC} to access from anywhere!"
fi

