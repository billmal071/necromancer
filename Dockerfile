# ── Build stage ──────────────────────────────────────────────────────────────
FROM node:22-slim AS build

WORKDIR /app

# Copy manifests first for layer-cache efficiency
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts

# Copy source and compile
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build

# ── Runtime stage ─────────────────────────────────────────────────────────────
FROM node:22-slim AS runtime

# Create a non-root user/group
RUN groupadd --gid 1001 necromancer \
 && useradd --uid 1001 --gid necromancer --shell /bin/sh --create-home necromancer

WORKDIR /app

# Copy manifests and install production deps only
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts

# Copy compiled output from build stage
COPY --from=build /app/dist ./dist

# Drop to non-root
USER necromancer

# The CLI writes output to ./out/<slug>/ relative to cwd; expose the port
# for any future HTTP surface and declare it for documentation purposes.
ENV PORT=3000
EXPOSE $PORT

# Lightweight health check – the binary just prints usage and exits 1 if no
# args are provided, which is enough to prove the Node runtime and dist are
# intact.
HEALTHCHECK --interval=30s --timeout=10s --start-period=5s --retries=3 \
  CMD node dist/cli.js --help 2>&1 | grep -q 'Usage:' || exit 1

ENTRYPOINT ["node", "dist/cli.js"]
