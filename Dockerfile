# Stage 1: Build frontend (Vite React production build)
FROM node:22-alpine AS builder

# Create non-root user early so ownership is set correctly
RUN addgroup -S appgroup && adduser -S appuser -G appgroup

WORKDIR /app

# Install build dependencies
RUN apk add --no-cache \
    python3 \
    make \
    g++ \
    git

# Copy package files and install dependencies
COPY package.json package-lock.json* ./
RUN npm ci

# Copy source code and build
COPY . .
RUN npm run build

# Stage 2: Install production dependencies
FROM node:22-alpine AS dependencies

WORKDIR /app

# Create non-root user
RUN addgroup -S appgroup && adduser -S appuser -G appgroup

# Copy only package files from builder to install production deps only
COPY --from=builder /app/package.json /app/package-lock.json* ./
# Install only production dependencies to keep image small
RUN npm ci --omit=dev --omit=optional

# Stage 3: Production runtime
FROM node:22-alpine AS runtime

# Create non-root user (match the group from earlier stages)
RUN addgroup -S appgroup && adduser -S appuser -G appgroup

WORKDIR /app

# Set environment
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    STATIC_DIR=/app/dist

# Install minimal runtime deps (tini for signal handling)
RUN apk add --no-cache tzdata

# Copy production node_modules from stage 2
COPY --from=dependencies /app/node_modules ./node_modules

# Copy backend source code
COPY backend/src ./backend/src

# Copy migration files
COPY database/migrations ./database/migrations

# Copy built frontend distribution
COPY --from=builder /app/dist ./dist

# Copy storage directory for avatars (persistent volume)
# The volume is mounted at /app/storage, but we need the directory to exist
RUN mkdir -p /app/storage/avatars

# Copy package.json for env reference
COPY --from=dependencies /app/package.json ./

# Set correct ownership
RUN chown -R appuser:appgroup /app
RUN chown -R appuser:appgroup /app/dist
RUN chown -R appuser:appgroup /app/storage

# Switch to non-root user
USER appuser

# Expose the application port
EXPOSE 3000

# Healthcheck: verify app + DB connectivity
HEALTHCHECK --interval=30s --timeout=10s --start-period=40s --retries=3 \
  CMD wget --no-verbose --tries=1 --spider "http://127.0.0.1:3000/api/health" -O - || exit 1

# Start the backend server
CMD ["node", "backend/src/server.js"]
