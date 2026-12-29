import { fromBinary, toBinary } from '@bufbuild/protobuf';
import { Binary, type Collection } from 'mongodb';
import { getDb } from '../db/mongo.js';
import { MonsterDefSchema } from '../generated/n3/v1/monster_pb.js';
import { PlayerDefSchema } from '../generated/n3/v1/player_pb.js';
import { battleMap } from './map.js';
import { BATTLE_TIMEOUT_MS, restoreStartedRoom, type Room, type StartedRoomStore } from './rooms.js';

// MongoDB started_rooms: 시작됐지만 아직 결과가 오지 않은 방.
// 메인 서버를 다시 시작해도 전투 서버의 setup·결과 보고가 이어지게 한다 (docs/DEPLOYMENT.md 3.1).
// - 방이 시작될 때 저장, 결과가 저장되면 삭제
// - 결과가 오지 않으면 expiresAt(시작 + 1시간)에 MongoDB 가 자동 삭제 (TTL 인덱스)
// - 맵은 모든 스테이지를 전투 서버에 보내는 MapDefinition 바이트 그대로 저장한다. 다시 읽어도 바이트·sha256 이 같아 전투 서버가 같은 맵으로 확인한다
export interface StartedRoomDoc {
  _id: string; // roomId
  roomNo: number;
  hostId: string;
  playerIds: string[];
  seed: number; // 전투 서버에 보낸 시드. 결과 저장(battle_results) 때 함께 남긴다
  maps?: { mapId: string; data: Binary }[]; // 진행 순서. data = n3.v1.MapDefinition 바이트. 이 필드가 생기기 전에 저장된 방이면 없음
  mapId?: string; // 예전 형식 (맵 하나). 읽기만 한다
  mapData?: Binary;
  playerInfo?: Binary; // n3.v1.PlayerDef 바이트. 콘텐츠가 없거나 이 필드가 생기기 전에 저장된 방이면 없음
  monsterInfo?: Binary; // n3.v1.MonsterDef 바이트. 위와 같음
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
        roomNo: room.roomNo,
        hostId: room.hostId,
        playerIds: room.playerIds,
        seed: room.seed,
        maps: room.maps.map((m) => ({ mapId: m.mapId, data: new Binary(m.data) })),
        ...(room.playerInfo && { playerInfo: new Binary(toBinary(PlayerDefSchema, room.playerInfo)) }),
        ...(room.monsterInfo && { monsterInfo: new Binary(toBinary(MonsterDefSchema, room.monsterInfo)) }),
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

function savedMaps(doc: StartedRoomDoc): NonNullable<StartedRoomDoc['maps']> {
  if (doc.maps) return doc.maps;
  return doc.mapData ? [{ mapId: doc.mapId ?? '', data: doc.mapData }] : [];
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
      roomNo: doc.roomNo ?? 0,
      hostId: doc.hostId,
      playerIds: doc.playerIds,
      seed: doc.seed,
      maps: savedMaps(doc).map((m) => battleMap(new Uint8Array(m.data.buffer), m.mapId)),
      playerInfo: doc.playerInfo && fromBinary(PlayerDefSchema, new Uint8Array(doc.playerInfo.buffer)),
      monsterInfo: doc.monsterInfo && fromBinary(MonsterDefSchema, new Uint8Array(doc.monsterInfo.buffer)),
      startedAt: doc.startedAt.getTime(),
    });
  }
  return docs.length;
}
