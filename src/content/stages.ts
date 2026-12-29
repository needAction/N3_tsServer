import type { MapDefinition } from '../generated/n3/v1/map_pb.js';

// 맵 ID 규칙: stage_<스테이지 2자리>_<방 2자리> (예: stage_01_02), 마지막은 stage_boss.
// 스테이지 하나가 씬 하나다. 스테이지 단위로 묶어 전투 서버에 보낸다 (src/matchmaking/map.ts).

export const BOSS_STAGE_ID = 'stage_boss';

export interface MapPosition {
  stageId: string; // stage_01, stage_boss
  stage: number; // 보스는 Infinity (항상 마지막)
  room: number; // 스테이지 안 순서 (1부터)
}

/** 맵 ID 를 읽는다. 규칙에 맞지 않으면 undefined */
export function parseMapId(mapId: string): MapPosition | undefined {
  if (mapId === BOSS_STAGE_ID) return { stageId: BOSS_STAGE_ID, stage: Infinity, room: 1 };
  const match = /^(stage_(\d{2}))_(\d{2})$/.exec(mapId);
  return match ? { stageId: match[1], stage: Number(match[2]), room: Number(match[3]) } : undefined;
}

/** 진행 순서 비교: 스테이지 번호 -> 방 번호, 보스는 마지막 */
export function comparePosition(a: MapPosition, b: MapPosition): number {
  return a.stage === b.stage ? a.room - b.room : a.stage < b.stage ? -1 : 1;
}

/** 맵 ID. 상세 형식은 mapId, 간단 형식({ "map": ... })은 map.mapId */
export function mapIdOf(map: MapDefinition): string {
  return (map.mapId || map.map?.mapId || '').trim();
}
