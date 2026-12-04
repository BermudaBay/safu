FROM docker.io/library/node:24.23.0-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY sdk/package.json sdk/
COPY backend/package.json backend/
COPY frontend/package.json frontend/
RUN npm ci
COPY sdk/src sdk/src
COPY frontend frontend
ARG VITE_RPC_URLS= VITE_EXTENSION_URL_CHROME= VITE_EXTENSION_URL_EDGE= VITE_EXTENSION_URL_FIREFOX= VITE_EXTENSION_URL_FALLBACK=
RUN npm run build -w frontend

FROM docker.io/library/node:24.23.0-slim
WORKDIR /app
COPY package.json package-lock.json ./
COPY sdk/package.json sdk/
COPY backend/package.json backend/
RUN npm ci -w backend --omit=dev --ignore-scripts && npm cache clean --force && mkdir /data && chown node:node /data
COPY sdk/src sdk/src
COPY backend/src backend/src
COPY --from=build /app/frontend/dist web
USER node
WORKDIR /app/backend
ENV NODE_ENV=production PORT=8787 DB_PATH=/data/safu.sqlite TRUST_PROXY=1 WEB_DIR=/app/web
EXPOSE 8787
CMD ["node", "--disable-warning=ExperimentalWarning", "src/main.ts"]
