FROM node:24-alpine
WORKDIR /app
COPY package*.json ./
RUN NODE_OPTIONS="--max-old-space-size=96 --max-semi-space-size=2" \
    npm ci --omit=dev --ignore-scripts --maxsockets=1 --no-audit --no-fund --no-progress
COPY public ./public
COPY server.js media-discovery.js ./
USER node
EXPOSE 3000
CMD ["node","server.js"]
