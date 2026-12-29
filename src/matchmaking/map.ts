import { createHash } from 'node:crypto';
import { create, toBinary, type MessageShape } from '@bufbuild/protobuf';
import { StageMapsSchema } from '../generated/n3/v1/internal_pb.js';
import { MapDefinitionSchema } from '../generated/n3/v1/map_pb.js';
import { comparePosition, mapIdOf, parseMapId } from '../content/stages.js';
import { content } from '../content/store.js';

/** 이번 판에 쓸 맵(방 하나). 전투 서버·클라이언트에는 data 바이트를 그대로 보내고, 받은 쪽은 sha256 으로 확인한다 */
export interface BattleMap {
  mapId: string; // 로그·결과 저장용
  data: Uint8Array; // MapDefinition 직렬화 바이트
  sha256: Uint8Array; // sha256(data), 32바이트
}

export function sha256(data: Uint8Array): Uint8Array {
  return new Uint8Array(createHash('sha256').update(data).digest());
}

export function battleMap(data: Uint8Array, mapId: string): BattleMap {
  return { mapId, data, sha256: sha256(data) };
}

/**
 * 방이 시작될 때 이번 판의 맵 전부를 진행 순서로 정한다: stage_01_01, stage_01_02, stage_02_01, ..., stage_boss.
 * - 원본: 서버 시작 시 읽은 content/n3.v1.MapDefinition/*.json. 이름 규칙은 콘텐츠 검사에서 확인한다 (src/content/mapCheck.ts)
 * - 방에 저장해 두므로 진행 중에 콘텐츠가 바뀌어도 그 방은 같은 맵을 쓴다
 * - 간단 형식은 최상위 map_id 를 채워 보낸다 (받는 쪽이 형식과 상관없이 map_id 로 확인할 수 있게)
 * 전투 서버로만 전달된다 (스테이지 단위: stageMaps). 클라이언트에는 전투 서버를 거쳐서만 간다.
 */
export function battleMaps(): BattleMap[] {
  return content()
    .list(MapDefinitionSchema)
    .flatMap(({ message }) => {
      const mapId = mapIdOf(message);
      const position = parseMapId(mapId);
      return position ? [{ position, mapId, message }] : [];
    })
    .sort((a, b) => comparePosition(a.position, b.position))
    .map(({ mapId, message }) => battleMap(toBinary(MapDefinitionSchema, { ...message, mapId }), mapId));
}

const stageIdOf = (map: BattleMap) => parseMapId(map.mapId)?.stageId ?? map.mapId;

/** 한 스테이지(씬)의 맵 묶음. stageId 를 비우면 첫 스테이지. 그런 스테이지가 없으면 undefined */
export function stageMaps(maps: readonly BattleMap[], stageId?: string): MessageShape<typeof StageMapsSchema> | undefined {
  const stageIds = [...new Set(maps.map(stageIdOf))];
  const index = stageId === undefined ? 0 : stageIds.indexOf(stageId);
  const id = stageIds[index];
  if (id === undefined) return undefined;
  return create(StageMapsSchema, {
    stageId: id,
    maps: maps.filter((m) => stageIdOf(m) === id).map((m) => ({ mapId: m.mapId, mapData: m.data, mapSha256: m.sha256 })),
    nextStageId: stageIds[index + 1] ?? '',
  });
}
