# 遠端部署用（給 ChatGPT、claude.ai 的自訂連接器接）
FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
# --ignore-scripts：這時候原始碼還沒複製進來，不能讓 prepare 先跑 build
RUN npm ci --ignore-scripts
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3333 DOMAIN_ALPHA_HOME=/data
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
COPY data ./data
VOLUME ["/data"]
EXPOSE 3333
CMD ["node", "dist/mcp/http.js"]
