import type { FastifyInstance, FastifyRequest } from 'fastify';
import { ErrorCode, ErrorResponseSchema } from '../generated/n3/v1/common_pb.js';
import { verifyToken } from '../session/tokens.js';
import { sendProto } from './protobuf.js';

declare module 'fastify' {
  interface FastifyRequest {
    /** 액세스 토큰으로 확인한 요청자. requireAuth 를 건 라우트에서만 채워진다 */
    playerId: string;
  }
}

const BEARER = /^Bearer ([A-Za-z0-9_-]{1,128})$/;

/** 이 플러그인 범위의 모든 라우트에 Authorization: Bearer <access_token> 을 요구한다. 없거나 틀리면 401 */
export function requireAuth(app: FastifyInstance): void {
  app.decorateRequest('playerId', '');
  app.addHook('onRequest', async (req: FastifyRequest, reply) => {
    const token = BEARER.exec(req.headers.authorization ?? '')?.[1];
    const playerId = token ? await verifyToken(token) : undefined;
    if (!playerId) {
      // 잘못된 접속 기록. 토큰 값은 남기지 않는다
      req.log.warn({ ip: req.ip, method: req.method, url: req.url, reason: token ? 'invalid or expired token' : 'missing token' }, 'unauthorized');
      return sendProto(reply, ErrorResponseSchema, { code: ErrorCode.UNAUTHORIZED, message: 'unauthorized' }, 401);
    }
    req.playerId = playerId;
  });
}
