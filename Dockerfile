FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends python3 python3-pil ca-certificates && rm -rf /var/lib/apt/lists/*
RUN python3 -c "from PIL import features; assert features.check('webp'), 'WebP codec missing'"
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY . .
ENV NODE_ENV=production PORT=8080
EXPOSE 8080
CMD ["node","server.js"]
