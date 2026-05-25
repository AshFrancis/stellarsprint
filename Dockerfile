# santa-runner backend — hardened multi-stage build.
# Built ON the box from synced source (see ash-server1/projects/santarunner).
# Only the backend ships; the frontend is deployed separately to Cloudflare Pages.

# ---- builder ----
FROM node:20-bookworm-slim AS builder
# python3 + build-essential: only used if better-sqlite3 has no prebuilt binary
# for this platform. Discarded with the builder stage regardless.
RUN apt-get update && apt-get install -y --no-install-recommends python3 build-essential \
    && rm -rf /var/lib/apt/lists/*
RUN corepack enable && corepack prepare pnpm@9.15.0 --activate
WORKDIR /app
# manifests first (layer cache). All 3 workspace pkgs so --frozen-lockfile is consistent.
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY packages/simulation/package.json ./packages/simulation/
COPY packages/backend/package.json ./packages/backend/
COPY packages/frontend/package.json ./packages/frontend/
RUN pnpm install --frozen-lockfile
# backend + its workspace dependency (simulation) — no frontend source
COPY packages/simulation ./packages/simulation
COPY packages/backend ./packages/backend
RUN pnpm --filter "@santa-runner/backend..." build
# prune dev dependencies (native modules already compiled in the step above)
RUN pnpm install --frozen-lockfile --prod

# ---- runner ----
FROM node:20-bookworm-slim AS runner
ENV NODE_ENV=production PORT=8080
WORKDIR /app
# whole tree: keeps the pnpm workspace symlinks + compiled better-sqlite3 intact
COPY --from=builder --chown=node:node /app /app
# SQLite data dir, owned by the non-root runtime user; mounted as a volume
RUN mkdir -p /data && chown node:node /data
USER node
EXPOSE 8080
CMD ["node", "packages/backend/dist/index.js"]
