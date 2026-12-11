import 'dotenv/config';
import { fileURLToPath } from 'node:url';

/**
 * TRUST_PROXY: 공개 API 앞에 있는 프록시(로드밸런서·Nginx 등)를 믿고 X-Forwarded-For 의 접속자 IP 를 쓸지.
 * - 비움 / false: 믿지 않음 (기본). 프록시 없이 바로 받을 때
 * - 프록시 IP·대역 목록 "10.0.0.5,10.0.1.0/24": 이 주소에서 온 요청만 헤더를 믿음 (권장)
 * - 숫자 "1": 바로 앞 프록시 단계 수만큼 믿음 (프록시 주소가 자주 바뀌는 관리형 로드밸런서)
 * true 는 받지 않는다: 아무나 헤더로 IP 를 속여 로그·IP 빈도 제한을 피할 수 있다.
 */
export function parseTrustProxy(value: string | undefined): false | number | string[] {
  const v = (value ?? '').trim();
  if (!v || v === 'false') return false;
  if (v === 'true') throw new Error('TRUST_PROXY=true 는 쓸 수 없습니다. 프록시 IP·대역 목록이나 프록시 단계 수(숫자)를 넣으세요');
  if (/^\d+$/.test(v)) return Number(v);
  return v.split(',').map((s) => s.trim()).filter(Boolean);
}

export const config = {
  port: Number(process.env.PORT ?? 3000),
  // 내부 API(전투 서버 전용) 포트와 주소. 기본은 이 PC 에서만 접속 가능. Docker 에서는 0.0.0.0 (포트는 publish 하지 않음)
  internalPort: Number(process.env.INTERNAL_PORT ?? 3001),
  internalHost: process.env.INTERNAL_HOST ?? '127.0.0.1',
  mongoUri: process.env.MONGO_URI ?? 'mongodb://localhost:27017',
  mongoDb: process.env.MONGO_DB ?? 'n3',
  // 전투 동기화 서버와 공유하는 내부 API 키. 비어 있으면 내부 API는 모든 요청을 거부한다.
  internalApiKey: process.env.INTERNAL_API_KEY ?? '',
  // 전투 서버 내부 주소 (예: http://battle:7780). 방이 시작되면 여기로 전투 정보를 밀어 넣는다 (src/battle/setupPush.ts).
  // 비우면 보내지 않는다: 전투 서버가 첫 입장 때 /internal/battles/setup 으로 가져간다 (전투 서버 없는 개발·테스트)
  battleServerUrl: (process.env.BATTLE_SERVER_URL ?? '').trim(),
  // 전투 입장권 서명 키 "<key_id>:<base64>". 비어 있으면 서버가 시작하지 않는다 (src/battle/tickets.ts)
  battleTicketSigningKey: process.env.BATTLE_TICKET_SIGNING_KEY ?? '',
  // 기획 콘텐츠(JSON) 폴더. 기본값: 저장소의 content/ (Docker 이미지에서는 /app/content)
  contentDir: process.env.CONTENT_DIR ?? fileURLToPath(new URL('../../content/', import.meta.url)),
  // API 문서(/docs). 기본값: 개발에서는 켜고 NODE_ENV=production 에서는 끈다. DOCS_ENABLED=true/false 로 덮어쓴다.
  docsEnabled: process.env.DOCS_ENABLED ? process.env.DOCS_ENABLED === 'true' : process.env.NODE_ENV !== 'production',
  // 공개 API 앞 프록시 신뢰 (위 parseTrustProxy). 내부 API 서버에는 적용하지 않는다
  trustProxy: parseTrustProxy(process.env.TRUST_PROXY),
  // 로그 파일 폴더 (날짜별 main-YYYY-MM-DD.log, 한국 날짜). 비우면 파일에 쓰지 않는다. Docker 에서는 /app/logs (볼륨)
  logDir: (process.env.LOG_DIR ?? 'logs').trim(),
  // 로그 파일 보관 일수. 지난 파일은 시작 시와 1시간마다 지운다
  logRetentionDays: Math.max(1, Number(process.env.LOG_RETENTION_DAYS ?? 3) || 3),
};
