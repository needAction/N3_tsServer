import Fastify, { type FastifyError, type FastifyInstance } from 'fastify';
import { ErrorCode, ErrorResponseSchema } from '../generated/n3/v1/common_pb.js';
import { registerProtobufParser, sendProto } from './protobuf.js';
import { healthRoutes } from './routes/health.js';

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
        code: isClientError ? ErrorCode.BAD_REQUEST : ErrorCode.INTERNAL,
        message: isClientError ? err.message : 'internal error',
      },
      err.statusCode ?? 500,
    );
  });

  app.setNotFoundHandler((_req, reply) =>
    sendProto(reply, ErrorResponseSchema, { code: ErrorCode.NOT_FOUND, message: 'not found' }, 404),
  );

  app.register(healthRoutes);

  return app;
}
