FROM node:22-bookworm-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl openssl unzip \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json package-lock.json ./
COPY packages/db/package.json packages/db/package.json
COPY packages/shared/package.json packages/shared/package.json
COPY packages/commerce/package.json packages/commerce/package.json
COPY apps/api/package.json apps/api/package.json
COPY services/agent/package.json services/agent/package.json
COPY services/mcp-server/package.json services/mcp-server/package.json
RUN npm ci

COPY . .
RUN npm run db:generate

# The dataset has no redistribution licence, so it is not in git. Fetch it at image build.
ARG DATASET_URL="https://d2ufls9ug2ki79.cloudfront.net/uploaded/1797832421911-twiggy_genie_v1.zip"
RUN mkdir -p data \
  && curl -fsSL "$DATASET_URL" -o /tmp/dataset.zip \
  && unzip -q /tmp/dataset.zip -d data \
  && rm /tmp/dataset.zip \
  && test -f data/twiggy_genie_v1/dishes.json \
  && test -f data/twiggy_genie_v1/restaurants.json \
  && test -f data/twiggy_genie_v1/intents.json

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    AGENT_PORT=3000 \
    API_INTERNAL_PORT=4000 \
    MCP_PORT=3001 \
    MCP_PATH=/mcp \
    EVAL_TOKEN_ENABLED=true

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["sh", "scripts/start.sh"]
