# ---- build ----
FROM node:26.14.0-alpine AS build
WORKDIR /app
COPY package.json package-lock.json .npmrc ./
RUN npm ci
COPY tsconfig.json buf.yaml buf.gen.yaml ./
COPY proto ./proto
COPY src ./src
RUN npm run proto:ts && npm run build

# ---- runtime ----
FROM node:26.14.0-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json .npmrc ./
RUN npm ci --omit=dev
COPY --from=build /app/dist ./dist
# 기획 콘텐츠: 서버 시작 시 읽고 검사한다 (src/content/store.ts)
COPY content ./content
# 로그 파일 폴더 (LOG_DIR, 날짜별 main-YYYY-MM-DD.log, 3일 보관). 볼륨을 붙여도 node 사용자가 쓸 수 있게 미리 만든다
RUN mkdir -p /app/logs && chown node:node /app/logs
ENV LOG_DIR=/app/logs
USER node
EXPOSE 3000
CMD ["node", "dist/index.js"]
