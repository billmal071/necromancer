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

# The viewer reads pre-generated reports from ./site/reports (read-only data, no repo code)
COPY site ./site

# Drop to non-root
USER necromancer

ENV PORT=3000
EXPOSE $PORT

# Health check: use a tiny inline Node script to hit /health over HTTP.
# No curl, no wget, no child_process — just the built-in http module.
HEALTHCHECK --interval=30s --timeout=10s --start-period=10s --retries=3 \
  CMD node -e "\
const h=require('http');\
h.get('http://127.0.0.1:'+process.env.PORT+'/health',r=>{\
  process.exit(r.statusCode===200?0:1);\
}).on('error',()=>process.exit(1));"

# Default: run the web server.
# CLI is still accessible via:  docker run --entrypoint node <image> dist/cli.js <args>
CMD ["node", "dist/server.js"]
