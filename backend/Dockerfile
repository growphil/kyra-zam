# ==============================================================================
# Multi-Stage Production Dockerfile for KYRA ZAM 2.0 Backend (Node/Fastify/Prisma)
# ==============================================================================

# ---- Stage 1: Build & Compile TypeScript ----
FROM node:20-alpine AS builder

WORKDIR /app

# Install OpenSSL for Prisma engine compatibility
RUN apk add --no-cache openssl libc6-compat

# Copy package manifests
COPY package*.json ./

# Install all dependencies (including devDependencies needed for build)
RUN npm ci

# Copy Prisma schema
COPY prisma ./prisma/

# Generate Prisma Client
RUN npx prisma generate

# Copy source code and TypeScript config
COPY tsconfig.json ./
COPY src ./src/

# Compile TypeScript to dist/
RUN npm run build
RUN mkdir -p dist/generated && cp -a src/generated/client dist/generated/client && test -f dist/generated/client/index.js

# Prune devDependencies to keep production image lean
RUN npm prune --production

# ---- Stage 2: Minimal Production Runner ----
FROM node:20-alpine AS runner

WORKDIR /app

# OpenSSL & dumb-init for proper signal handling in AWS ECS
RUN apk add --no-cache openssl libc6-compat dumb-init curl

ENV NODE_ENV=production
ENV PORT=8000

# Copy node_modules with generated Prisma client (owned by non-root UID/GID 1000:1000)
COPY --chown=1000:1000 --from=builder /app/node_modules ./node_modules
COPY --chown=1000:1000 --from=builder /app/dist ./dist
COPY --chown=1000:1000 --from=builder /app/package*.json ./
COPY --chown=1000:1000 --from=builder /app/prisma ./prisma
COPY --chown=1000:1000 public ./public

# Run as non-root UID/GID 1000:1000 (matches built-in `node` user and UAT host mount ownership)
USER 1000:1000

# Health check using curl
HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=3 \
  CMD curl -f http://localhost:8000/health || exit 1

EXPOSE 8000

# Run container with dumb-init to handle SIGINT/SIGTERM gracefully
ENTRYPOINT ["dumb-init", "--"]
CMD ["node", "dist/server.js"]
