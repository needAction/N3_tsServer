import { MongoServerError, type Collection } from 'mongodb';
import { getDb } from '../db/mongo.js';
import { BattleAbortReason } from '../generated/n3/v1/internal_pb.js';
import { MatchError, finishRoom, findStartedRoom, removeStartedRoom } from './rooms.js';

export interface BattleResultDoc {
  _id: string; // roomId. 같은 방의 결과는 한 건만 저장된다 (동시 보고도 _id 중복으로 막힘)
  playerIds: string[];
  winnerIds: string[]; // 비어 있으면 무승부
  seed: number; // 전투 무작위 요소에 쓴 시드 (버그 재현 시 같은 판을 다시 만들 수 있도록 보관)
  mapId: string;
  startedAt: Date;
  finishedAt: Date;
}

const DUPLICATE_KEY_ERROR = 11000;

export function battleResultsCollection(): Collection<BattleResultDoc> {
  return getDb().collection<BattleResultDoc>('battle_results');
}

/**
 * 전투 서버가 보낸 결과를 저장하고 방을 정리한다.
 *
 * - 처음 보고: 시작된 방과 참가자 명단을 검증하고 저장한다.
 * - 같은 결과를 다시 보냄(응답 유실 후 재시도, 동시 보고): 성공으로 처리한다.
 * - 이미 저장된 결과와 다른 결과: 409.
 * - 시작된 방도 저장된 결과도 없음: 404.
 * - 저장 실패: 에러를 그대로 던진다. 방이 남아 있으므로 전투 서버가 다시 보낼 수 있다.
 */
export async function saveBattleResult(
  roomId: string,
  winnerIds: string[],
  results: Collection<BattleResultDoc> = battleResultsCollection(),
): Promise<void> {
  const room = findStartedRoom(roomId);
  if (!room) {
    // 방이 이미 정리됨: 저장 후 응답이 유실되어 다시 보낸 경우인지 확인
    const saved = await results.findOne({ _id: roomId });
    if (!saved) throw new MatchError(404, 'battle not found');
    ensureSameResult(saved, winnerIds);
    return;
  }

  if (!winnerIds.every((id) => room.playerIds.includes(id))) throw new MatchError(400, 'winner is not in the room');

  try {
    await results.insertOne({
      _id: room.roomId,
      playerIds: room.playerIds,
      winnerIds,
      seed: room.seed,
      mapId: room.maps[0]?.mapId ?? '',
      startedAt: new Date(room.startedAt),
      finishedAt: new Date(),
    });
  } catch (err) {
    if (!isDuplicateKeyError(err)) throw err; // 방을 남겨 두어 재시도할 수 있게 한다
    // 다른 요청이 먼저 저장했거나, 이전 저장의 응답만 유실된 경우
    const saved = await results.findOne({ _id: room.roomId });
    if (!saved) throw err;
    ensureSameResult(saved, winnerIds);
  }
  finishRoom(room);
  // 결과가 저장됐으므로 재시작 대비용 사본은 지운다. 실패해도 결과는 저장됐고, 1시간 뒤 TTL 로 지워진다
  await removeStartedRoom(room.roomId).catch((err: unknown) => console.warn('[battleResults] started_rooms 삭제 실패', room.roomId, err));
}

function ensureSameResult(saved: BattleResultDoc, winnerIds: string[]): void {
  if (!sameIdSet(saved.winnerIds, winnerIds)) {
    throw new MatchError(409, 'battle result already reported with different winners');
  }
}

/** 순서와 중복을 무시하고 같은 id 집합인지 비교 */
function sameIdSet(a: string[], b: string[]): boolean {
  const sa = new Set(a);
  const sb = new Set(b);
  return sa.size === sb.size && [...sa].every((id) => sb.has(id));
}

function isDuplicateKeyError(err: unknown): boolean {
  return err instanceof MongoServerError && err.code === DUPLICATE_KEY_ERROR;
}

const ABORT_DETAIL_MAX = 200;

/**
 * 전투 서버가 보낸 전투 무산(맵 로드 실패, 전원 이탈)을 처리한다.
 * 협동 게임이라 전적은 남기지 않고 시작된 방만 지운다. 이미 없는 방(재전송, 결과 저장 후, 1시간 경과)도 성공으로 처리한다.
 */
export async function abortBattle(roomId: string, reason: BattleAbortReason, detail: string): Promise<void> {
  if (reason === BattleAbortReason.UNSPECIFIED) throw new MatchError(400, 'abort reason is required');
  const room = findStartedRoom(roomId);
  const text = detail.length > ABORT_DETAIL_MAX ? detail.slice(0, ABORT_DETAIL_MAX) : detail;
  if (!room) {
    console.info(`[battleResults] 전투 무산 보고: 방 ${roomId}는 이미 정리됨 (${BattleAbortReason[reason]})`);
    return;
  }
  console.warn(
    `[battleResults] 전투 무산: 방 ${room.roomId} #${room.roomNo}, 맵 ${room.maps[0]?.mapId ?? ''}, 참가자 ${room.playerIds.join(', ')}, ` +
      `사유 ${BattleAbortReason[reason]}${text ? ` (${text})` : ''}. 전적 없이 방을 지웁니다.`,
  );
  finishRoom(room);
  await removeStartedRoom(room.roomId).catch((err: unknown) => console.warn('[battleResults] started_rooms 삭제 실패', room.roomId, err));
}
