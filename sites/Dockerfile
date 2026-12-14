# Coolify: base directory = sites, Dockerfile = Dockerfile
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json ./
COPY scripts ./scripts
COPY shared ./shared
RUN node scripts/build.mjs

FROM nginx:1.27-alpine
COPY deploy/ru/default.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist/ru/ /usr/share/nginx/html/
EXPOSE 80
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1/healthz || exit 1
