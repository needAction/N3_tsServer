import { getDb } from '../db/mongo.js';
import { MatchError, finishRoom, getStartedRoom } from './rooms.js';

export interface BattleResultDoc {
  _id: string; // roomId
  playerIds: string[];
  winnerIds: string[]; // 비어 있으면 무승부
  seed: number; // 맵 생성에 쓴 시드 (버그 재현 시 같은 맵을 다시 만들 수 있도록 보관)
  startedAt: Date;
  finishedAt: Date;
}

/** 전투 서버가 보낸 결과를 저장하고 방을 정리한다. 저장에 실패하면 방이 남아 있으므로 다시 보낼 수 있다. */
export async function saveBattleResult(roomId: string, winnerIds: string[]): Promise<void> {
  const room = getStartedRoom(roomId);
  if (!winnerIds.every((id) => room.playerIds.includes(id))) throw new MatchError(400, 'winner is not in the room');

  await getDb()
    .collection<BattleResultDoc>('battle_results')
    .insertOne({
      _id: room.roomId,
      playerIds: room.playerIds,
      winnerIds,
      seed: room.seed,
      startedAt: new Date(room.startedAt),
      finishedAt: new Date(),
    });
  finishRoom(room);
}
