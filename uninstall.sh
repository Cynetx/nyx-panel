#!/bin/bash
# ====================================================
# 🛡️ Nyx Panel Complete Uninstaller by Cynet Security
# ====================================================

RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
CYAN='\033[0;36m'
NC='\033[0m'

if [ "$EUID" -ne 0 ]; then
  echo -e "${RED}❌ Error: Please run as root (use sudo bash uninstall.sh).${NC}"
  exit 1
fi

echo -e "${RED}====================================================${NC}"
echo -e "${RED}🗑️ Starting Nyx Panel Complete Purge & Uninstall...${NC}"
echo -e "${RED}====================================================${NC}"

# 1. Stop & Disable Systemd Service
echo -e "${YELLOW}🛑 Stopping and disabling nyx.service...${NC}"
systemctl stop nyx 2>/dev/null || true
systemctl disable nyx 2>/dev/null || true
rm -f /etc/systemd/system/nyx.service
systemctl daemon-reload 2>/dev/null || true
systemctl reset-failed nyx 2>/dev/null || true

if [ ! -d /run/systemd/system ] && [ -f /run/nyx-panel.pid ] && [ -x /usr/local/bin/nyx ]; then
  /usr/local/bin/nyx stop || exit 1
fi
rm -f /usr/local/bin/nyx
rm -rf /opt/nyx

echo -e "${GREEN}====================================================${NC}"
echo -e "${GREEN}✅ Nyx Panel has been 100% completely uninstalled!${NC}"
echo -e "${GREEN}====================================================${NC}"
