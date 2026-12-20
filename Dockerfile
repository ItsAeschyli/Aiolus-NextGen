# Multi-stage build for Aeolus monorepo (shared packages + API + Web)

FROM node:22-alpine AS base
WORKDIR /app

# 1. Dependency installation stage
FROM base AS deps
COPY package.json ./
COPY packages/shared-types/package.json ./packages/shared-types/
COPY packages/scoring/package.json ./packages/scoring/
COPY apps/api/package.json ./apps/api/
COPY apps/web/package.json ./apps/web/
RUN npm install

# 2. Build stage (packages -> api -> web)
FROM deps AS builder
COPY tsconfig.base.json vitest.config.ts ./
COPY packages ./packages
COPY apps ./apps
COPY data ./data
COPY scripts ./scripts
RUN npm run build

# 3. API runtime stage
FROM node:22-alpine AS api
WORKDIR /app
ENV NODE_ENV=production
COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/packages/shared-types/package.json ./packages/shared-types/package.json
COPY --from=builder /app/packages/shared-types/dist ./packages/shared-types/dist
COPY --from=builder /app/packages/scoring/package.json ./packages/scoring/package.json
COPY --from=builder /app/packages/scoring/dist ./packages/scoring/dist
COPY --from=builder /app/apps/api/package.json ./apps/api/package.json
COPY --from=builder /app/apps/api/dist ./apps/api/dist
COPY --from=builder /app/data/thresholds ./data/thresholds
RUN mkdir -p /app/data/generated
EXPOSE 3001
CMD ["node", "apps/api/dist/server.js"]

# 4. Web preview / static serving stage
FROM node:22-alpine AS web
WORKDIR /app
ENV NODE_ENV=production
COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/apps/web/package.json ./apps/web/package.json
COPY --from=builder /app/apps/web/vite.config.ts ./apps/web/vite.config.ts
COPY --from=builder /app/apps/web/dist ./apps/web/dist
EXPOSE 5173
CMD ["npm", "run", "preview", "-w", "@aeolus/web", "--", "--host", "0.0.0.0", "--port", "5173"]
