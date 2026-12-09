import 'dotenv/config';
import { fileURLToPath } from 'node:url';

export const config = {
  port: Number(process.env.PORT ?? 3000),
  // 내부 API(전투 서버 전용) 포트와 주소. 기본은 이 PC 에서만 접속 가능. Docker 에서는 0.0.0.0 (포트는 publish 하지 않음)
  internalPort: Number(process.env.INTERNAL_PORT ?? 3001),
  internalHost: process.env.INTERNAL_HOST ?? '127.0.0.1',
  mongoUri: process.env.MONGO_URI ?? 'mongodb://localhost:27017',
  mongoDb: process.env.MONGO_DB ?? 'n3',
  // 전투 동기화 서버와 공유하는 내부 API 키. 비어 있으면 내부 API는 모든 요청을 거부한다.
  internalApiKey: process.env.INTERNAL_API_KEY ?? '',
  // 전투 입장권 서명 키 "<key_id>:<base64>". 비어 있으면 서버가 시작하지 않는다 (src/battle/tickets.ts)
  battleTicketSigningKey: process.env.BATTLE_TICKET_SIGNING_KEY ?? '',
  // 기획 콘텐츠(JSON) 폴더. 기본값: 저장소의 content/ (Docker 이미지에서는 /app/content)
  contentDir: process.env.CONTENT_DIR ?? fileURLToPath(new URL('../../content/', import.meta.url)),
  // API 문서(/docs). 기본값: 개발에서는 켜고 NODE_ENV=production 에서는 끈다. DOCS_ENABLED=true/false 로 덮어쓴다.
  docsEnabled: process.env.DOCS_ENABLED ? process.env.DOCS_ENABLED === 'true' : process.env.NODE_ENV !== 'production',
};
