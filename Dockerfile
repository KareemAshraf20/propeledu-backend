# syntax=docker/dockerfile:1

FROM node:20-slim AS deps
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm install --omit=dev --no-audit --no-fund

FROM node:20-slim
WORKDIR /app

# Run as a non-root user (Cloud Run runs containers as non-root anyway, but
# this keeps local `docker run` consistent with that).
RUN useradd --create-home --uid 1001 appuser
USER appuser

COPY --chown=appuser:appuser --from=deps /app/node_modules ./node_modules
COPY --chown=appuser:appuser package.json ./
COPY --chown=appuser:appuser src ./src

ENV NODE_ENV=production
# Cloud Run injects PORT automatically; 8080 is the default it expects.
ENV PORT=8080
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s \
  CMD node -e "fetch('http://localhost:'+ (process.env.PORT||8080) +'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "src/server.js"]
