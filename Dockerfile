FROM node:22-bookworm-slim

ENV NODE_ENV=production

# Optional system libs if running Chromium outside @sparticuz/chromium bundle
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    fonts-liberation \
    libasound2 \
    libatk-bridge2.0-0 \
    libatk1.0-0 \
    libcairo2 \
    libcups2 \
    libdbus-1-3 \
    libdrm2 \
    libexpat1 \
    libgbm1 \
    libglib2.0-0 \
    libgtk-3-0 \
    libnspr4 \
    libnss3 \
    libpango-1.0-0 \
    libpangocairo-1.0-0 \
    libx11-6 \
    libx11-xcb1 \
    libxcb1 \
    libxcomposite1 \
    libxdamage1 \
    libxext6 \
    libxfixes3 \
    libxrandr2 \
    libxshmfence1 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json package-lock.json* ./
RUN npm install --include=dev --legacy-peer-deps

COPY . .
RUN npm run build

EXPOSE 3000

CMD ["sh", "-c", "if [ -n \"$SQL_HOST\" ] && [ -n \"$SQL_USER\" ]; then SQL_ADMIN_USER=\"${SQL_ADMIN_USER:-$SQL_USER}\" SQL_ADMIN_PASSWORD=\"${SQL_ADMIN_PASSWORD:-$SQL_PASSWORD}\" npx drizzle-kit push --force --config=src/db/drizzle.config.ts; fi && npm start"]
