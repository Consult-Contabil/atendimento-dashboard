FROM node:22-alpine

ENV NODE_ENV=production \
    PORT=4318 \
    HEALTH_PORT=4319 \
    HOST=0.0.0.0 \
    HEALTH_HOST=127.0.0.1

RUN addgroup -g 10002 -S contabilpulse && \
    adduser -u 10002 -S -G contabilpulse -H -s /sbin/nologin contabilpulse

WORKDIR /app

COPY package.json index.html ./
COPY assets ./assets
COPY integration/messenger.mjs ./integration/messenger.mjs
COPY scripts/prepare-ui.mjs ./scripts/prepare-ui.mjs
COPY server ./server

RUN node scripts/prepare-ui.mjs && \
    rm -f scripts/prepare-ui.mjs && \
    chown -R root:root /app && \
    chmod -R a+rX /app

USER 10002:10002

EXPOSE 4318

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD ["node", "/app/server/healthcheck.mjs"]

CMD ["node", "/app/server/index.mjs"]
