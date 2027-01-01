# --- Builder stage
FROM node:23-alpine AS builder
WORKDIR /app

# Install Python for node-gyp native module builds
RUN apk add --no-cache python3

# Copy package.json first to cache node_modules
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .

# Match packageManager in package.json (pnpm is not bundled in the Node image)
RUN corepack enable && corepack prepare pnpm@11.5.2 --activate

RUN pnpm install

# Copy code and build with cached modules
COPY . .
# Use increased memory mode for building;
# sandbox environments may need 4GB+ for full Electron/Vite build
ARG NODE_OPTIONS=--max-old-space-size=4096
ENV NODE_OPTIONS=${NODE_OPTIONS}
RUN pnpm run build:web && pnpm run build:server

# --- Production stage
FROM nginxinc/nginx-unprivileged:alpine-slim

USER root
RUN apk add --no-cache ffmpeg nodejs

COPY --chown=nginx:nginx --from=builder /app/out/server /app/out/server
COPY --chown=nginx:nginx --from=builder /app/out/shared /app/out/shared
COPY --chown=nginx:nginx --from=builder /app/package.json /app/package.json
COPY --chown=nginx:nginx --from=builder /app/out/web /usr/share/nginx/html
COPY --chown=nginx:nginx ./settings.js.template /etc/nginx/templates/settings.js.template
COPY --chown=nginx:nginx ng.conf.template /etc/nginx/templates/default.conf.template

RUN mkdir -p /run/dlna && chown nginx:nginx /run/dlna

ENV SERVER_LOCK=false SERVER_NAME="" SERVER_TYPE="" SERVER_URL="" REMOTE_URL=""
ENV LEGACY_AUTHENTICATION="" ANALYTICS_DISABLED="" PUBLIC_PATH="/"

USER nginx

EXPOSE 9180
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:9180/').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"
CMD ["nginx", "-g", "daemon off;"]
