import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import Fastify, { type FastifyError, type FastifyInstance } from 'fastify';
import { config } from '../config/index.js';
import { ErrorCode, ErrorResponseSchema } from '../generated/n3/v1/common_pb.js';
import { buildOpenApiDocument, DOCS_PREFIX } from './openapi.js';
import { BODY_LIMIT_BYTES, registerProtobufParser, sendProto } from './protobuf.js';
import { loggerStream } from '../log/files.js';
import { kstTimestamp } from '../log/time.js';
import { DEFAULT_AUTH_RATE_LIMITS, type AuthRateLimits } from './rateLimit.js';
import { authRoutes } from './routes/auth.js';
import { healthRoutes } from './routes/health.js';
import { internalRoutes } from './routes/internal.js';
import { roomRoutes } from './routes/rooms.js';

export interface ServerOptions {
  /** /docs (Swagger UI) 와 /docs/json (OpenAPI) 노출 여부. 기본값은 config.docsEnabled */
  docs?: boolean;
  /** 로그인·가입 빈도 제한. 기본값 DEFAULT_AUTH_RATE_LIMITS (테스트에서 바꿈) */
  authRateLimits?: AuthRateLimits;
  /** 앞단 프록시 신뢰 (X-Forwarded-For). 기본값 config.trustProxy */
  trustProxy?: false | number | string[];
}

const STATUS_CODES: Record<number, ErrorCode> = {
  401: ErrorCode.UNAUTHORIZED,
  404: ErrorCode.NOT_FOUND,
  429: ErrorCode.TOO_MANY_REQUESTS,
  503: ErrorCode.BATTLE_SERVER_UNAVAILABLE,
};

/** 두 서버가 함께 쓰는 기본 설정: protobuf 본문, 오류 응답 */
function baseApp(trustProxy: false | number | string[] = false): FastifyInstance {
  // 숫자는 "가까운 프록시 n단계까지 믿음" (Fastify 타입에 숫자가 없어 함수로 넘긴다)
  const trust = typeof trustProxy === 'number' ? (_address: string, hop: number) => hop < trustProxy : trustProxy;
  // 로그 time 은 한국 시간 문자열 (예: 2026-12-11T17:05:01.123+09:00)
  const app = Fastify({ logger: { timestamp: kstTimestamp, stream: loggerStream }, bodyLimit: BODY_LIMIT_BYTES, trustProxy: trust });

  registerProtobufParser(app);

  app.setErrorHandler((err: FastifyError, req, reply) => {
    const status = err.statusCode ?? 500;
    // 503(전투 서버 전달 실패)은 원인이 정해진 실패라 그대로 알려 준다. 자세한 원인은 전달 시도 로그에 있다
    const expected = status < 500 || status === 503;
    // 클라이언트 잘못(4xx, 빈도 제한 포함)은 누가(IP) 무엇을 했는지 한 줄로 남긴다. 서버 오류만 스택까지
    if (expected)
      req.log.warn({ ip: req.ip, method: req.method, url: req.url, statusCode: status, reason: err.message }, 'request rejected');
    else req.log.error(err);
    sendProto(
      reply,
      ErrorResponseSchema,
      {
        code: STATUS_CODES[status] ?? (expected ? ErrorCode.BAD_REQUEST : ErrorCode.INTERNAL),
        message: expected ? err.message : 'internal error',
      },
      status,
    );
  });

  app.setNotFoundHandler((_req, reply) =>
    sendProto(reply, ErrorResponseSchema, { code: ErrorCode.NOT_FOUND, message: 'not found' }, 404),
  );
  return app;
}

/** 클라이언트용 공개 API (PORT). 내부 API 는 여기 없다: 공개 포트로 /internal/* 를 부르면 404 */
export function buildServer({
  docs = config.docsEnabled,
  authRateLimits = DEFAULT_AUTH_RATE_LIMITS,
  trustProxy = config.trustProxy,
}: ServerOptions = {}): FastifyInstance {
  const app = baseApp(trustProxy);

  if (docs) {
    // 라우트 스키마로 문서를 만들지 않는다: 본문이 protobuf 바이너리라 JSON Schema 검증을 붙이면 기존 계약이 깨진다.
    app.register(swagger, { mode: 'static', specification: { document: buildOpenApiDocument() } });
    app.register(swaggerUi, {
      routePrefix: DOCS_PREFIX,
      // Swagger UI 는 protobuf 바이너리 본문을 만들 수 없으므로 GET 만 Try it out 을 허용한다.
      uiConfig: { supportedSubmitMethods: ['get'], defaultModelsExpandDepth: 1 },
    });
  }

  app.register(healthRoutes);
  app.register(authRoutes, { prefix: '/auth', rateLimits: authRateLimits });
  app.register(roomRoutes);

  return app;
}

/**
 * 전투 서버 전용 내부 API (INTERNAL_PORT). 공개 포트와 따로 열어 외부에 노출하지 않는다.
 * Docker 에서는 포트를 publish 하지 않고 같은 네트워크의 전투 서버만 부른다 (docs/DEPLOYMENT.md).
 */
export function buildInternalServer(): FastifyInstance {
  const app = baseApp();
  app.register(healthRoutes);
  app.register(internalRoutes, { prefix: '/internal' });
  return app;
}
