import type { MessageInitShape } from '@bufbuild/protobuf';
import type { MapInfoSchema } from '../generated/n3/v1/map_pb.js';

export type MapInfo = MessageInitShape<typeof MapInfoSchema>;

/**
 * 시드로 맵을 생성한다. 같은 시드면 항상 같은 맵이 나와야 한다.
 * 결과는 전투 동기화 서버로만 전달된다 (BattleSetup.map). 클라이언트에는 전투 서버를 거쳐서만 간다.
 * TODO: 맵 형식이 기획으로 정해지면 구현 (시드 기반 결정론적 난수 사용)
 *   - 맵 구조는 map.proto의 MapInfo가 기준이다. 파일·MongoDB로 관리할 때는 MapInfo의 JSON 형태(toJson)로 둔다.
 *     (README "데이터 포맷")
 */
export function generateMap(_seed: number): MapInfo {
  return {};
}
