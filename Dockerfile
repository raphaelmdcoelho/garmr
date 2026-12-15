FROM node:24-slim AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY tsconfig*.json ./
COPY src ./src
RUN npm run build

FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production GARMR_DB_PATH=/data/garmr.db GARMR_BACKUP_DIR=/backups
COPY package*.json ./
RUN npm ci --omit=dev
COPY --from=build /app/dist ./dist
RUN mkdir /data /backups && chown node:node /data /backups
VOLUME /data
EXPOSE 3000
USER node
CMD ["node", "dist/main.js"]
