FROM node:22-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e AS web
WORKDIR /app/web
COPY web/package.json web/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY web/ ./
RUN npm run build

FROM node:22-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e AS server-deps
WORKDIR /app/server
COPY server/package.json server/package-lock.json ./
# better-sqlite3 ships prebuilt modules for Linux x64/arm64, but npm ci ignores its "gypfile": false and would compile it,
# hence no install scripts. On other CPUs the prebuilt module does not load, then it is compiled.
RUN (npm ci --omit=dev --ignore-scripts --no-audit --no-fund && node -e "new (require('better-sqlite3'))(':memory:').close()") \
 || (apt-get update && apt-get install -y --no-install-recommends python3 make g++ && npm ci --omit=dev --no-audit --no-fund)

FROM node:22-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e
RUN apt-get update \
 && apt-get install -y --no-install-recommends iputils-ping traceroute tzdata ca-certificates poppler-utils tesseract-ocr tesseract-ocr-deu \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app/server
ENV NODE_ENV=production DATA_DIR=/data PORT=3000 TZ=Europe/Berlin
COPY --from=server-deps /app/server/node_modules ./node_modules
COPY server/package.json ./
COPY server/src ./src
COPY --from=web /app/web/dist ./public
EXPOSE 3000
HEALTHCHECK --interval=60s --timeout=5s --start-period=20s \
  CMD node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "src/index.js"]
