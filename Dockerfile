# Build stage
FROM node:20-alpine AS builder

# Install build dependencies for native modules (usb, etc)
RUN apk add --no-cache python3 make g++ linux-headers eudev-dev

# Install pnpm
RUN corepack enable && corepack prepare pnpm@latest --activate

WORKDIR /app

# Copy package files
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/simulation/package.json ./packages/simulation/
COPY packages/backend/package.json ./packages/backend/
COPY packages/frontend/package.json ./packages/frontend/

# Install dependencies
RUN pnpm install --frozen-lockfile

# Copy source code
COPY packages/simulation ./packages/simulation
COPY packages/backend ./packages/backend
COPY packages/frontend ./packages/frontend

# Copy assets needed for frontend
COPY logo.png ./
COPY WalkingSackSanta-Sheet.png ./
COPY IdleSackSanta-Sheet.png ./

# Build simulation package
RUN pnpm --filter simulation build

# Build backend
RUN pnpm --filter backend build

# Build frontend
RUN pnpm --filter frontend build

# Production stage
FROM node:20-alpine AS runner

# Install runtime dependencies for native modules
RUN apk add --no-cache python3 make g++ linux-headers eudev-dev

# Install pnpm
RUN corepack enable && corepack prepare pnpm@latest --activate

WORKDIR /app

# Copy package files for production install
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/simulation/package.json ./packages/simulation/
COPY packages/backend/package.json ./packages/backend/

# Install production dependencies only
RUN pnpm install --frozen-lockfile --prod

# Copy built artifacts
COPY --from=builder /app/packages/simulation/dist ./packages/simulation/dist
COPY --from=builder /app/packages/backend/dist ./packages/backend/dist
COPY --from=builder /app/packages/frontend/dist ./packages/frontend/dist

# Set environment
ENV NODE_ENV=production
ENV PORT=8080

EXPOSE 8080

# Run the backend
CMD ["node", "packages/backend/dist/index.js"]
