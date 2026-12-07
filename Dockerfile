FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
# Footer link to the company site, baked into the client at build time.
ARG VITE_COMPANY_URL=""
ENV VITE_COMPANY_URL=$VITE_COMPANY_URL
RUN npm run build

FROM node:24-alpine
LABEL org.opencontainers.image.title="json.wtf" org.opencontainers.image.source="https://github.com/SmugZombie/json.wtf"
ENV NODE_ENV=production PORT=8080
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY server ./server
COPY --from=build /app/dist ./dist
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:8080/healthz || exit 1
CMD ["node", "server/index.ts"]
