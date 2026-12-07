FROM node:22-bookworm

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --legacy-peer-deps
# Headless shell only: the server never opens a visible browser (smaller image, faster deploys)
RUN npx playwright install --with-deps --only-shell chromium

COPY . .
RUN npm run build

ENV NODE_ENV=production
# Portal dates are IST; containers default to UTC
ENV TZ=Asia/Kolkata
# Tender feed snapshot (mount a Render Disk here to keep it across deploys)
ENV DATA_DIR=/app/.data
ENV AUTO_REFRESH_MINUTES=15
# One Chromium at a time (scheduled sync and NIT readings queue) — keeps a 512 MB instance stable
ENV MAX_BROWSERS=1
ENV PORT=10000
EXPOSE 10000
CMD ["npm", "start"]
