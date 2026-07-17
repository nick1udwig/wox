# syntax=docker/dockerfile:1.7
FROM node:22-bookworm-slim AS build
WORKDIR /workspace
RUN corepack enable

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/contracts/package.json packages/contracts/package.json
COPY packages/ui/package.json packages/ui/package.json
COPY packages/config/package.json packages/config/package.json
RUN pnpm install --frozen-lockfile

COPY apps apps
COPY packages packages
COPY migrations migrations
RUN pnpm build
RUN pnpm --filter @wox/api deploy --prod --legacy /out/api

FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production \
    WOX_HOST=127.0.0.1 \
    WOX_PORT=3000 \
    WOX_DATABASE_PATH=/data/wox.sqlite
WORKDIR /app
COPY --from=build /out/api /app
COPY --from=build /workspace/apps/web/dist /app/apps/web/dist
COPY --from=build /workspace/migrations /app/migrations
RUN mkdir -p /data && chmod 0700 /data && chown -R node:node /app /data
USER node
VOLUME ["/data"]
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"
CMD ["node", "dist/src/index.js"]
