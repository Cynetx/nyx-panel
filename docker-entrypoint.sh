#!/bin/sh
set -e

echo "===================================================="
echo "🚀 [Nyx Panel] Starting in Cloud Container (PaaS)..."
echo "===================================================="

# Auto-migrate database schema on startup
cd /app/backend
npx --no-install prisma db push --skip-generate

# Start Node.js API + Xray manager + Web UI
exec node dist/index.js
