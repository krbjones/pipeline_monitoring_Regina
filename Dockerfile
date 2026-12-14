FROM node:22-alpine
WORKDIR /app
# Static app: the image serves public/ (HTML/JS/CSS + the prebuilt GeoJSON in public/data).
COPY package.json server.js ./
COPY public ./public
ENV HOST=0.0.0.0 PORT=8765 NODE_ENV=production
EXPOSE 8765
USER node
HEALTHCHECK --interval=30s --timeout=5s CMD wget -qO- http://127.0.0.1:${PORT}/healthz || exit 1
CMD ["node", "server.js"]
