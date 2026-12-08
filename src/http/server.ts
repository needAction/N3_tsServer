import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import Fastify, { type FastifyError, type FastifyInstance } from 'fastify';
import { config } from '../config/index.js';
import { ErrorCode, ErrorResponseSchema } from '../generated/n3/v1/common_pb.js';
import { buildOpenApiDocument, DOCS_PREFIX } from './openapi.js';
import { registerProtobufParser, sendProto } from './protobuf.js';
import { authRoutes } from './routes/auth.js';
import { healthRoutes } from './routes/health.js';
import { internalRoutes } from './routes/internal.js';
import { roomRoutes } from './routes/rooms.js';

export interface ServerOptions {
  /** /docs (Swagger UI) 와 /docs/json (OpenAPI) 노출 여부. 기본값은 config.docsEnabled */
  docs?: boolean;
}

export function buildServer({ docs = config.docsEnabled }: ServerOptions = {}): FastifyInstance {
  const app = Fastify({ logger: true });

  registerProtobufParser(app);

  app.setErrorHandler((err: FastifyError, _req, reply) => {
    app.log.error(err);
    const isClientError = (err.statusCode ?? 500) < 500;
    sendProto(
      reply,
      ErrorResponseSchema,
      {
        code: !isClientError ? ErrorCode.INTERNAL : err.statusCode === 404 ? ErrorCode.NOT_FOUND : ErrorCode.BAD_REQUEST,
        message: isClientError ? err.message : 'internal error',
      },
      err.statusCode ?? 500,
    );
  });

  app.setNotFoundHandler((_req, reply) =>
    sendProto(reply, ErrorResponseSchema, { code: ErrorCode.NOT_FOUND, message: 'not found' }, 404),
  );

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
  app.register(authRoutes, { prefix: '/auth' });
  app.register(roomRoutes);
  app.register(internalRoutes, { prefix: '/internal' });

  return app;
}
