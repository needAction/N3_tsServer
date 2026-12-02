import 'dotenv/config';

export const config = {
  port: Number(process.env.PORT ?? 3000),
  mongoUri: process.env.MONGO_URI ?? 'mongodb://localhost:27017',
  mongoDb: process.env.MONGO_DB ?? 'n3',
  // 전투 동기화 서버와 공유하는 내부 API 키. 비어 있으면 내부 API는 모든 요청을 거부한다.
  internalApiKey: process.env.INTERNAL_API_KEY ?? '',
};
