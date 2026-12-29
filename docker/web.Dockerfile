# syntax=docker/dockerfile:1
FROM node:24-alpine AS build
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
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund
COPY tsconfig.base.json ./
COPY packages/shared packages/shared
# The web app type-checks the demo mode, which reuses the generator's traffic model.
COPY apps/generator/src apps/generator/src
COPY apps/web apps/web
RUN npm run build -w @driftline/web

FROM nginx:1.29-alpine
COPY docker/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/apps/web/dist /usr/share/nginx/html
