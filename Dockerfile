# Ship only the self-host service, compiled dashboard and migrations. Put SQLite on a volume.
FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package*.json ./
COPY apps/web/package.json apps/web/
COPY apps/worker/package.json apps/worker/
RUN npm ci
COPY apps apps
COPY shared shared
COPY scripts scripts
COPY LICENSE THIRD_PARTY_NOTICES.md ./
COPY licenses licenses
COPY docs docs
RUN npm run build -w @agy/web && npm run build:vps && npm prune --omit=dev

FROM node:24-bookworm-slim
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/apps/worker/migrations ./apps/worker/migrations
COPY --from=build /app/apps/worker/dist/vps.mjs ./apps/worker/dist/vps.mjs
COPY --from=build /app/apps/web/dist ./apps/web/dist
COPY --from=build /app/LICENSE /app/THIRD_PARTY_NOTICES.md ./
COPY --from=build /app/licenses ./licenses
RUN mkdir -p /app/data && chown node:node /app/data
USER node
ENV LISTEN_HOST=0.0.0.0 PORT=8787
VOLUME /app/data
EXPOSE 8787
ENTRYPOINT ["node","apps/worker/dist/vps.mjs"]
