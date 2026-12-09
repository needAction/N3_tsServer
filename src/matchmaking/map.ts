import { clone, type MessageInitShape } from '@bufbuild/protobuf';
import { MapDefinitionSchema, MapInfoSchema } from '../generated/n3/v1/map_pb.js';
import { content } from '../content/store.js';

export type MapInfo = MessageInitShape<typeof MapInfoSchema>;

/**
 * 방이 시작될 때 이번 판의 맵을 정한다. 같은 시드·같은 콘텐츠면 항상 같은 맵이다.
 * - 후보: 서버 시작 시 읽은 content/n3.v1.MapDefinition/*.json (이름순)
 * - 선택: 시드 % 후보 수. 맵 안의 무작위 요소(배치 섞기 등)가 기획으로 정해지면 같은 시드로 여기서 가공한다.
 * 결과는 전투 동기화 서버로만 전달된다 (BattleSetup.map). 클라이언트에는 전투 서버를 거쳐서만 간다.
 * 맵 콘텐츠가 없으면 빈 맵 (테스트·콘텐츠 없는 환경).
 */
export function generateMap(seed: number): MapInfo {
  const candidates = content().list(MapDefinitionSchema).filter((entry) => entry.message.map);
  if (candidates.length === 0) return {};
  const picked = candidates[seed % candidates.length].message.map!;
  return clone(MapInfoSchema, picked);
}
