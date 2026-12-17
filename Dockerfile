# Stage 1: Build frontend (Vite React production build)
FROM node:22-alpine AS builder

WORKDIR /app

# All runtime dependencies are pure JS, so no C toolchain (python3/make/g++/git)
# is required. Skipping it keeps the build fast on a small 2 vCPU VPS.
COPY package.json package-lock.json* ./
# --include=dev is explicit: the build environment may set NODE_ENV=production,
# which would otherwise make npm ci skip devDependencies and break `vite build`.
RUN npm ci --include=dev --no-audit --no-fund

COPY . .
RUN npm run build

# Stage 2: Install production dependencies only
FROM node:22-alpine AS dependencies

WORKDIR /app

COPY package.json package-lock.json* ./
RUN npm ci --omit=dev --include=prod --no-audit --no-fund

# Stage 3: Production runtime
FROM node:22-alpine AS runtime

# Non-root user
RUN addgroup -S appgroup && adduser -S appuser -G appgroup

WORKDIR /app

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    STATIC_DIR=/app/dist

# tzdata for correct Asia/Jakarta timestamps in logs/emails.
RUN apk add --no-cache tzdata

# Production node_modules
COPY --from=dependencies /app/node_modules ./node_modules

# Backend source, migrations and the built frontend
COPY backend/src ./backend/src
COPY database/migrations ./database/migrations
COPY --from=builder /app/dist ./dist

# Persistent avatar storage lives on a mounted volume at /app/storage.
RUN mkdir -p /app/storage/avatars \
    && chown -R appuser:appgroup /app

USER appuser

EXPOSE 3000

# /api/health returns 200 only when the app and database are reachable.
HEALTHCHECK --interval=30s --timeout=10s --start-period=40s --retries=3 \
  CMD wget --no-verbose --tries=1 --spider "http://127.0.0.1:3000/api/health" || exit 1

# Run idempotent migrations first (schema_migrations tracks applied files),
# then exec the server so it receives SIGTERM directly.
CMD ["sh", "-c", "node backend/src/database/migrate.js && exec node backend/src/server.js"]