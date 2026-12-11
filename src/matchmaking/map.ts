import { createHash } from 'node:crypto';
import { toBinary } from '@bufbuild/protobuf';
import { MapDefinitionSchema } from '../generated/n3/v1/map_pb.js';
import { content } from '../content/store.js';

/** 이번 판에 쓸 맵. 전투 서버·클라이언트에는 data 바이트를 그대로 보내고, 받은 쪽은 sha256 으로 확인한다 */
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
 * 방이 시작될 때 이번 판의 맵을 정한다. 같은 시드·같은 콘텐츠면 항상 같은 맵이다.
 * - 후보: 서버 시작 시 읽은 content/n3.v1.MapDefinition/*.json (이름순)
 * - 선택: 시드 % 후보 수. 맵 안의 무작위 요소는 전투 서버가 같은 시드(BattleSetup.seed)로 정한다.
 * 결과는 전투 서버로만 전달된다 (BattleSetup.map_data). 클라이언트에는 전투 서버를 거쳐서만 간다.
 * 맵 콘텐츠가 없으면 빈 맵 (테스트·콘텐츠 없는 환경). 전투 서버는 map_id 가 빈 맵을 거절한다.
 */
export function generateMap(seed: number): BattleMap {
  const candidates = content().list(MapDefinitionSchema);
  if (candidates.length === 0) return battleMap(new Uint8Array(), '');
  const picked = candidates[seed % candidates.length].message;
  return battleMap(toBinary(MapDefinitionSchema, picked), picked.mapId);
}
