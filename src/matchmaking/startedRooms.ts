import { create, fromJson, toJson, type JsonValue } from '@bufbuild/protobuf';
import type { Collection } from 'mongodb';
import { getDb } from '../db/mongo.js';
import { MapInfoSchema } from '../generated/n3/v1/map_pb.js';
import { BATTLE_TIMEOUT_MS, restoreStartedRoom, type Room, type StartedRoomStore } from './rooms.js';

// MongoDB started_rooms: 시작됐지만 아직 결과가 오지 않은 방.
// 메인 서버를 다시 시작해도 전투 서버의 setup·결과 보고가 이어지게 한다 (docs/DEPLOYMENT.md 3.1).
// - 방이 시작될 때 저장, 결과가 저장되면 삭제
// - 결과가 오지 않으면 expiresAt(시작 + 1시간)에 MongoDB 가 자동 삭제 (TTL 인덱스)
// - 맵은 MapInfo 의 JSON 형태로 저장 (README 데이터 포맷)
export interface StartedRoomDoc {
  _id: string; // roomId
  hostId: string;
  playerIds: string[];
  seed: number; // 결과 저장(battle_results) 때 함께 남긴다. 서버 밖으로 나가지 않음
  map: JsonValue; // n3.v1.MapInfo JSON
  startedAt: Date;
  expiresAt: Date;
}

export function startedRoomsCollection(): Collection<StartedRoomDoc> {
  return getDb().collection<StartedRoomDoc>('started_rooms');
}

export function mongoStartedRoomStore(rooms: () => Collection<StartedRoomDoc> = startedRoomsCollection): StartedRoomStore {
  return {
    async save(room: Room) {
      const doc: StartedRoomDoc = {
        _id: room.roomId,
        hostId: room.hostId,
        playerIds: room.playerIds,
        seed: room.seed,
        map: toJson(MapInfoSchema, create(MapInfoSchema, room.map ?? {})),
        startedAt: new Date(room.startedAt),
        expiresAt: new Date(room.startedAt + BATTLE_TIMEOUT_MS),
      };
      // 이미 저장된 방(시작 요청 재전송)은 바꾸지 않는다
      await rooms().updateOne({ _id: doc._id }, { $setOnInsert: doc }, { upsert: true });
    },
    async remove(roomId: string) {
      await rooms().deleteOne({ _id: roomId });
    },
  };
}

/** 서버 시작 시 1회: TTL 인덱스 확인. 같은 인덱스가 있으면 아무것도 하지 않는다 */
export async function ensureStartedRoomIndexes(rooms: Collection<StartedRoomDoc> = startedRoomsCollection()): Promise<void> {
  await rooms.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0, name: 'expiresAt_ttl' });
}

/** 서버 시작 시 1회: 만료되지 않은 시작된 방을 메모리로 되살리고 개수를 돌려준다 */
export async function restoreStartedRooms(
  rooms: Collection<StartedRoomDoc> = startedRoomsCollection(),
  now = new Date(),
): Promise<number> {
  const docs = await rooms.find({ expiresAt: { $gt: now } }).toArray();
  for (const doc of docs) {
    restoreStartedRoom({
      roomId: doc._id,
      hostId: doc.hostId,
      playerIds: doc.playerIds,
      seed: doc.seed,
      map: fromJson(MapInfoSchema, doc.map),
      startedAt: doc.startedAt.getTime(),
    });
  }
  return docs.length;
}
