# syntax=docker/dockerfile:1
# One image recipe for every Node service: `--build-arg SERVICE=ingest|processor|api|alerts|generator`.
ARG NODE_VERSION=24-alpine

FROM node:${NODE_VERSION} AS manifests
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY packages/db/package.json packages/db/
COPY packages/node-kit/package.json packages/node-kit/
COPY apps/ingest/package.json apps/ingest/
COPY apps/processor/package.json apps/processor/
COPY apps/api/package.json apps/api/
COPY apps/alerts/package.json apps/alerts/
COPY apps/generator/package.json apps/generator/
COPY apps/web/package.json apps/web/

FROM manifests AS build
ARG SERVICE
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund
COPY tsconfig.base.json ./
COPY scripts/build-service.mjs scripts/
COPY packages packages
COPY apps/${SERVICE} apps/${SERVICE}
RUN npm run build -w @driftline/${SERVICE}

FROM manifests AS runtime
ARG SERVICE
ENV NODE_ENV=production
# Only the service's third-party runtime deps (workspace code is bundled into dist/).
RUN --mount=type=cache,target=/root/.npm npm ci --omit=dev --ignore-scripts --no-audit --no-fund -w @driftline/${SERVICE}

COPY --from=build /app/apps/${SERVICE}/dist /app/service
COPY packages/db/migrations /app/migrations
ENV MIGRATIONS_DIR=/app/migrations
USER node
WORKDIR /app/service
CMD ["node", "--enable-source-maps", "index.js"]
