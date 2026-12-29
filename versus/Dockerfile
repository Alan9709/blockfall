# Blockfall Versus: one container that serves the client and runs the Socket.IO server.
FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM node:22-slim
WORKDIR /app
# tsx runs the TypeScript server, so the runtime image keeps the full node_modules.
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
COPY server ./server
COPY shared ./shared
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3001 \
    DB_FILE=/data/versus.db
EXPOSE 3001
# Run tsx directly (not `npm start`) so Fly's stop signal reaches the server and it closes the database cleanly.
CMD ["node_modules/.bin/tsx", "server/index.ts"]
