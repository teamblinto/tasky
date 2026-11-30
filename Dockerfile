# syntax=docker/dockerfile:1
# Tasky v2: one image for prod and preview (architecture.md §11).
#   next build + tsc (server.ts, db/migrate.ts, the preview seed) → node dist/server.js
# No secrets are read at build time; all come from the host's env at run time.
# Base image pinned by digest; Dependabot (docker) proposes updates.
ARG NODE_IMAGE=node:22.23.5-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb

FROM ${NODE_IMAGE} AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH NEXT_TELEMETRY_DISABLED=1 COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
WORKDIR /app

# Full install for the build (dev tools: typescript, tailwind, postcss).
FROM base AS build
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile
COPY . .
RUN pnpm build

# Runtime dependencies only.
FROM base AS prod-deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile --prod

FROM ${NODE_IMAGE} AS runtime
# TASKY_DEPLOYED=1: the server refuses to start a test build, and db-seed
# refuses to run unless TASKY_ALLOW_SEED=1 (preview only).
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=10000 HOST=0.0.0.0 TASKY_DEPLOYED=1
WORKDIR /app
COPY --from=prod-deps --chown=root:root /app/node_modules ./node_modules
COPY --from=build --chown=root:root /app/package.json /app/next.config.ts ./
COPY --from=build --chown=root:root /app/.next ./.next
COPY --from=build --chown=root:root /app/dist ./dist
COPY --from=build --chown=root:root /app/public ./public
COPY --from=build --chown=root:root /app/db/migrations ./db/migrations
# Fake parity data for the preview service only (db-seed refuses elsewhere).
COPY --from=build --chown=root:root /app/fixtures/seed.json ./fixtures/seed.json
# Files are root-owned and read-only to the app user; Next's cache dir is the
# one writable path.
RUN mkdir -p .next/cache && chown node:node .next/cache
USER node
EXPOSE 10000
CMD ["node", "dist/server.js"]
