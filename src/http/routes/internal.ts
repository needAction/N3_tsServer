import { timingSafeEqual } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { config } from '../../config/index.js';
import { ErrorCode, ErrorResponseSchema } from '../../generated/n3/v1/common_pb.js';
import { BattleAbortSchema, BattleResultSchema, BattleSetupRequestSchema, BattleSetupSchema, BattleStageRequestSchema, StageMapsSchema, BattlePresenceSchema, BattlePresencePhase } from '../../generated/n3/v1/internal_pb.js';
import { abortBattle, saveBattleResult } from '../../matchmaking/battleResults.js';
import { getBattleStage, getStartedRoom, toBattleSetup, reportBattlePresence, MatchError } from '../../matchmaking/rooms.js';
import { protoRoute, sendProto } from '../protobuf.js';

function isValidKey(key: unknown): boolean {
  if (!config.internalApiKey || typeof key !== 'string') return false;
  const a = Buffer.from(key);
  const b = Buffer.from(config.internalApiKey);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** 전투 동기화 서버 전용 API. x-internal-key 헤더가 INTERNAL_API_KEY 와 같아야 한다. */
export async function internalRoutes(app: FastifyInstance): Promise<void> {
  // 방 없음과 내부 API 경로 없음을 구분합니다. 공개 API의 404 계약은 유지합니다.
  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof MatchError && err.statusCode === 404 && err.message === 'battle not found')
      return sendProto(reply, ErrorResponseSchema, { code: ErrorCode.BATTLE_NOT_FOUND, message: err.message }, 404);
    throw err;
  });
  app.addHook('onRequest', async (req, reply) => {
    if (!isValidKey(req.headers['x-internal-key'])) {
      // 내부 포트에 키 없이 들어온 요청. 키 값은 남기지 않는다
      req.log.warn({ ip: req.ip, method: req.method, url: req.url, reason: 'invalid internal key' }, 'unauthorized');
      return sendProto(reply, ErrorResponseSchema, { code: ErrorCode.UNAUTHORIZED, message: 'unauthorized' }, 401);
    }
  });

  // 예비 경로: 전투 서버가 밀어 넣기를 받지 못한 방(전투 서버 재시작 등)의 전투 정보를 가져간다. 밀어 넣기와 같은 내용
  protoRoute(app, { path: '/battles/setup', request: BattleSetupRequestSchema, response: BattleSetupSchema }, ({ roomId }) =>
    toBattleSetup(getStartedRoom(roomId)),
  );

  // 씬 전환: 다음 스테이지(02_01 ~ 02_마지막, ..., stage_boss)의 맵 전부. 첫 스테이지는 전투 정보(BattleSetup.stage)에 들어 있다
  protoRoute(app, { path: '/battles/stage', request: BattleStageRequestSchema, response: StageMapsSchema }, ({ roomId, stageId }) => {
    const stage = getBattleStage(roomId, stageId);
    app.log.info({ roomId, stageId, maps: stage.maps.map((m) => m.mapId).join(','), next: stage.nextStageId || '없음' }, '스테이지 맵 전달');
    return stage;
  });

  // 전투 서버가 준비·진행 상태를 보고하며, 수신 시각을 전투 생존 기준으로 사용합니다.
  protoRoute(app, { path: '/battles/presence', request: BattlePresenceSchema }, ({ roomId, phase }) => {
    if (phase !== BattlePresencePhase.PREPARED && phase !== BattlePresencePhase.RUNNING)
      throw new MatchError(400, 'valid battle phase is required');
    if (reportBattlePresence(roomId, phase === BattlePresencePhase.RUNNING ? 'running' : 'prepared'))
      app.log.info({ roomId, phase: BattlePresencePhase[phase] }, '전투 서버 상태 수신');
  });

  // 전투 종료 시: 결과 보고
  protoRoute(app, { path: '/battles/result', request: BattleResultSchema }, async ({ roomId, winnerIds }) => {
    await saveBattleResult(roomId, winnerIds);
  });

  // 결과 없이 끝난 전투(맵 로드 실패, 전원 이탈): 전적 없이 방만 지운다
  protoRoute(app, { path: '/battles/abort', request: BattleAbortSchema }, async ({ roomId, reason, detail }) => {
    await abortBattle(roomId, reason, detail);
  });
}
