import type { FastifyInstance } from 'fastify';
import { HealthResponseSchema } from '../../generated/n3/v1/common_pb.js';
import { protoRoute } from '../protobuf.js';

export async function healthRoutes(app: FastifyInstance): Promise<void> {
  protoRoute(app, { method: 'get', path: '/health', response: HealthResponseSchema }, () => ({
    status: 'ok',
    serverTimeMs: BigInt(Date.now()),
  }));
}
