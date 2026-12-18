# ---- build the React app ---------------------------------------------------------------
FROM node:24-alpine AS web
WORKDIR /src
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY index.html vite.config.js ./
COPY public ./public
COPY src ./src
RUN npm run build

# ---- run the API (no npm packages at runtime: only Node's built-ins) ------------------------
FROM node:24-alpine
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8787 STATIC_DIR=/app/dist DB_PATH=/data/securinets-ai.db TRUST_PROXY=true
WORKDIR /app
COPY --chown=root:root server ./server
COPY --from=web --chown=root:root /src/dist ./dist
RUN rm -rf server/test server/dev && mkdir -p /data && chown node:node /data
USER node
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:8787/api/health >/dev/null || exit 1
CMD ["node", "server/index.js"]
