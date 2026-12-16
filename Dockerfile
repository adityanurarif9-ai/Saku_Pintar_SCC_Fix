FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev

FROM node:24-bookworm-slim
ENV NODE_ENV=production PORT=3000 MEDIA_DIR=/app/.local-data/avatars
WORKDIR /app
COPY --from=build --chown=node:node /app/package*.json ./
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
COPY --from=build --chown=node:node /app/server ./server
COPY --from=build --chown=node:node /app/scripts/db-init.mjs /app/scripts/import-backup.mjs ./scripts/
RUN mkdir -p /app/.local-data/avatars && chown -R node:node /app/.local-data
USER node
EXPOSE 3000
CMD ["node","server/index.mjs"]
