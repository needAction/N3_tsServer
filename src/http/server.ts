import Fastify, { type FastifyError, type FastifyInstance } from 'fastify';
import { ErrorCode, ErrorResponseSchema } from '../generated/n3/v1/common_pb.js';
import { registerProtobufParser, sendProto } from './protobuf.js';
import { healthRoutes } from './routes/health.js';
import { internalRoutes } from './routes/internal.js';
import { roomRoutes } from './routes/rooms.js';

export function buildServer(): FastifyInstance {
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

  app.register(healthRoutes);
  app.register(roomRoutes);
  app.register(internalRoutes, { prefix: '/internal' });

  return app;
}
