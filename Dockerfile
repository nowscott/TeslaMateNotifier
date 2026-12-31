# ---- 构建阶段：装依赖 + tsc 编译 + 裁掉 devDependencies ----
FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY tsconfig.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

# ---- 运行阶段：只带 node_modules 和编译产物 ----
FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
COPY --from=build --chown=node:node /app/package.json ./package.json
RUN mkdir /data && chown node:node /data
ENV DATA_DIR=/data
COPY --chown=node:node public ./public
USER node
HEALTHCHECK --interval=60s --timeout=5s --start-period=120s --retries=3 CMD node -e "process.exit(Date.now()-Number(require('fs').readFileSync(process.env.DATA_DIR+'/heartbeat','utf8'))<240000?0:1)"
CMD ["node", "dist/index.js"]
