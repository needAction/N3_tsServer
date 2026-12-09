// 방·초대 API 테스트용: 플레이어별 액세스 토큰을 발급해 Bearer 헤더로 요청한다.
// 토큰 저장소는 기본 메모리 저장소를 쓰므로 DB 가 필요 없다.
import { create, toBinary, type DescMessage, type MessageInitShape } from '@bufbuild/protobuf';
import type { FastifyInstance } from 'fastify';
import { issueToken } from '../../src/session/tokens.js';

const tokens = new Map<string, string>();

/** 플레이어의 토큰 (처음 한 번만 발급. 다시 발급하면 이전 토큰이 무효가 되므로 재사용) */
export async function tokenOf(playerId: string): Promise<string> {
  let token = tokens.get(playerId);
  if (!token) {
    token = (await issueToken(playerId)).token;
    tokens.set(playerId, token);
  }
  return token;
}

/** playerId 로 로그인한 상태에서 POST. schema 가 없으면 본문 없이 보낸다 */
export async function asPlayer<T extends DescMessage>(
  app: FastifyInstance,
  playerId: string,
  url: string,
  schema?: T,
  body?: MessageInitShape<T>,
) {
  const authorization = `Bearer ${await tokenOf(playerId)}`;
  return app.inject({
    method: 'POST',
    url,
    headers: schema ? { 'content-type': 'application/x-protobuf', authorization } : { authorization },
    ...(schema && { payload: Buffer.from(toBinary(schema, create(schema, body))) }),
  });
}
