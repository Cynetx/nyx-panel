# ====================================================
# 🔥 Nyx Panel — Multi-Stage Production Dockerfile
# Optimized for Railway.app, Render, Fly.io & Self-Hosted Docker
# ====================================================

# --- Stage 1: Build Frontend SPA ---
FROM node:22-alpine AS frontend-builder
WORKDIR /app/frontend
COPY frontend/package*.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

# --- Stage 2: Build Backend API ---
FROM node:22-bookworm-slim AS backend-builder
RUN apt-get update && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*
WORKDIR /app/backend
COPY backend/package*.json ./
COPY backend/prisma ./prisma/
RUN npm ci
RUN npx prisma generate
COPY backend/ ./
RUN npm run build

# --- Stage 3: Production Runtime ---
FROM node:22-bookworm-slim AS runner

# Install essential tools
RUN apt-get update && apt-get install -y --no-install-recommends \
    curl \
    unzip \
    ca-certificates \
    procps \
    openssl \
    tzdata \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Copy built frontend static files to expected relative path
COPY --from=frontend-builder /app/frontend/dist /app/frontend/dist

# Copy backend dependencies and compiled code
WORKDIR /app/backend
COPY --from=backend-builder /app/backend/package*.json ./
COPY --from=backend-builder /app/backend/node_modules ./node_modules
COPY --from=backend-builder /app/backend/dist ./dist
COPY --from=backend-builder /app/backend/prisma ./prisma

# Download the release for the runtime architecture and verify the official SHA-256 digest.
RUN node -e "require('./dist/xray/downloader').ensureXrayBinary().catch(err => { console.error(err.message); process.exit(1) })"

# Create persistent data directory
RUN mkdir -p /data

# Copy entrypoint script
COPY docker-entrypoint.sh /app/docker-entrypoint.sh
RUN chmod +x /app/docker-entrypoint.sh

# Environment Defaults
ENV NODE_ENV=production \
    PORT=3000 \
    PAAS_MODE=true \
    DATA_DIR=/data \
    DATABASE_URL="file:/data/nyx.db"

EXPOSE 3000

ENTRYPOINT ["/app/docker-entrypoint.sh"]
