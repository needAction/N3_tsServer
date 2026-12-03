import { timingSafeEqual } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { config } from '../../config/index.js';
import { ErrorCode, ErrorResponseSchema } from '../../generated/n3/v1/common_pb.js';
import { BattleResultSchema, BattleSetupRequestSchema, BattleSetupSchema } from '../../generated/n3/v1/internal_pb.js';
import { saveBattleResult } from '../../matchmaking/battleResults.js';
import { getStartedRoom } from '../../matchmaking/rooms.js';
import { decodeBody, sendProto } from '../protobuf.js';

function isValidKey(key: unknown): boolean {
  if (!config.internalApiKey || typeof key !== 'string') return false;
  const a = Buffer.from(key);
  const b = Buffer.from(config.internalApiKey);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** 전투 동기화 서버 전용 API. x-internal-key 헤더가 INTERNAL_API_KEY 와 같아야 한다. */
export async function internalRoutes(app: FastifyInstance): Promise<void> {
  app.addHook('onRequest', async (req, reply) => {
    if (!isValidKey(req.headers['x-internal-key'])) {
      return sendProto(reply, ErrorResponseSchema, { code: ErrorCode.UNAUTHORIZED, message: 'unauthorized' }, 401);
    }
  });

  // 전투 시작 시: 참가자 명단과 맵 정보 조회
  app.post('/battles/setup', async (req, reply) => {
    const { roomId } = decodeBody(BattleSetupRequestSchema, req.body);
    const room = getStartedRoom(roomId);
    return sendProto(reply, BattleSetupSchema, {
      roomId: room.roomId,
      playerIds: room.playerIds,
      map: room.map, // 맵의 유일한 전달 경로. 클라이언트에는 전투 서버가 Mirror 로 보낸다
    });
  });

  // 전투 종료 시: 결과 보고
  app.post('/battles/result', async (req, reply) => {
    const { roomId, winnerIds } = decodeBody(BattleResultSchema, req.body);
    await saveBattleResult(roomId, winnerIds);
    return reply.code(204).send();
  });
}
