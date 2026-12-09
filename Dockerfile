# syntax=docker/dockerfile:1

FROM node:24-slim

WORKDIR /app

# Install production dependencies first for better Docker layer caching.
COPY package.json package-lock.json ./

RUN npm ci --omit=dev --no-audit --no-fund \
    && test -f node_modules/express/index.js \
    && npm cache clean --force

# Create and run as a non-root user.
RUN useradd --create-home --uid 1001 appuser

COPY --chown=appuser:appuser src ./src

USER appuser

ENV NODE_ENV=production

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s \
  CMD node -e "fetch('http://localhost:' + (process.env.PORT || 8080) + '/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "src/server.js"]
