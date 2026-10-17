# Optional private maintenance service. Build from repository root.
FROM node:22.23.3-bookworm-slim
WORKDIR /app
RUN npm install --global pnpm@10.34.5
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile --prod=false
COPY tsconfig.json ./
COPY src ./src
COPY scripts/enrich-ip-geo.ts ./scripts/enrich-ip-geo.ts
COPY data/geoip/maxmind ./data/geoip/maxmind
COPY deploy/ip-geo-maintenance/scheduler.mjs ./deploy/ip-geo-maintenance/scheduler.mjs
ENV NODE_ENV=production \
    IP_GEO_MAINTENANCE_SCHEDULE_ENABLED=false \
    IP_GEO_WORKER_ENABLED=false \
    IP_GEO_TENCENT_TERMS_CONFIRMED=false \
    IP_GEO_RETENTION_DAYS=90
USER node
CMD ["node", "deploy/ip-geo-maintenance/scheduler.mjs"]
