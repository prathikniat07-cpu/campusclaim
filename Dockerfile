FROM node:22-bookworm-slim
ENV NODE_ENV=production PORT=8080 DATA_DIR=/tmp/campusclaim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY --chown=node:node server.js store.js matching.js ./
COPY --chown=node:node lib/ ./lib/
COPY --chown=node:node public/ ./public/
USER node
EXPOSE 8080
CMD ["node", "server.js"]
