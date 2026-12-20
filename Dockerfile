# Multi-stage build for the Aiolus monorepo (shared packages + API + unified Web serving)

FROM node:22-alpine AS base
WORKDIR /app

# 1. Dependency installation stage
FROM base AS deps
COPY package.json package-lock.json ./
COPY packages/shared-types/package.json ./packages/shared-types/
COPY packages/scoring/package.json ./packages/scoring/
COPY apps/api/package.json ./apps/api/
COPY apps/web/package.json ./apps/web/
COPY apps/desktop/package.json ./apps/desktop/
# The container build never packages Electron; skip downloading its binary.
ENV ELECTRON_SKIP_BINARY_DOWNLOAD=1
RUN npm ci

# 2. Build stage (shared-types -> scoring -> api -> web)
FROM deps AS builder
COPY tsconfig.base.json vitest.config.ts ./
COPY packages ./packages
COPY apps ./apps
COPY data ./data
COPY scripts ./scripts
RUN npm run build

# 3. Single runtime stage: one process serves both API and built PWA frontend
FROM node:22-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production \
    PORT=3001 \
    DATA_DIR=/app/data/generated \
    SERVE_WEB=true
COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/packages/shared-types/package.json ./packages/shared-types/package.json
COPY --from=builder /app/packages/shared-types/dist ./packages/shared-types/dist
COPY --from=builder /app/packages/scoring/package.json ./packages/scoring/package.json
COPY --from=builder /app/packages/scoring/dist ./packages/scoring/dist
COPY --from=builder /app/apps/api/package.json ./apps/api/package.json
COPY --from=builder /app/apps/api/dist ./apps/api/dist
COPY --from=builder /app/apps/web/dist ./apps/web/dist
COPY --from=builder /app/data ./data
EXPOSE 3001
CMD ["node", "apps/api/dist/server.js"]
