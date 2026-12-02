import type { FastifyInstance } from 'fastify';
import { HealthResponseSchema } from '../../generated/n3/v1/common_pb.js';
import { sendProto } from '../protobuf.js';

export async function healthRoutes(app: FastifyInstance): Promise<void> {
  app.get('/health', async (_req, reply) =>
    sendProto(reply, HealthResponseSchema, { status: 'ok', serverTimeMs: BigInt(Date.now()) }),
  );
}
