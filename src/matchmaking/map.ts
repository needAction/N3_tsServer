import type { MessageInitShape } from '@bufbuild/protobuf';
import type { MapInfoSchema } from '../generated/n3/v1/map_pb.js';

export type MapInfo = MessageInitShape<typeof MapInfoSchema>;

/**
 * 시드로 맵을 생성한다. 같은 시드면 항상 같은 맵이 나와야 한다.
 * 결과는 클라이언트와 전투 동기화 서버에 그대로 전달된다.
 * TODO: 맵 형식이 기획으로 정해지면 구현 (시드 기반 결정론적 난수 사용)
 */
export function generateMap(_seed: number): MapInfo {
  return {};
}
