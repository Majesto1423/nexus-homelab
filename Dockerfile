# ---- Frontend bauen ----
FROM node:25-bookworm-slim AS web
WORKDIR /app/web
COPY web/package.json web/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY web/ ./
RUN npm run build

# ---- Server-Abhängigkeiten ----
FROM node:25-bookworm-slim AS server-deps
WORKDIR /app/server
COPY server/package.json server/package-lock.json ./
# better-sqlite3 nutzt normalerweise ein vorkompiliertes Modul; nur falls das fehlt, wird kompiliert
RUN npm ci --omit=dev --no-audit --no-fund \
 || (apt-get update && apt-get install -y --no-install-recommends python3 make g++ && npm ci --omit=dev --no-audit --no-fund)

# ---- Laufzeit ----
FROM node:25-bookworm-slim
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
