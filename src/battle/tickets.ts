import { createPrivateKey, createPublicKey, randomBytes, sign, type KeyObject } from 'node:crypto';
import { create, toBinary, type MessageInitShape } from '@bufbuild/protobuf';
import { BattleTicketPayloadSchema, BattleTicketSchema } from '../generated/n3/v1/ticket_pb.js';

// 전투 입장권 서명 (proto/n3/v1/ticket.proto). 메인 서버만 비밀키를 가진다.
// 키 형식 (환경 변수, 값은 로그·문서에 남기지 않는다)
//   BATTLE_TICKET_SIGNING_KEY = <key_id>:<Ed25519 비밀키 32바이트 base64>   (메인 서버)
//   BATTLE_TICKET_PUBLIC_KEYS = <key_id>:<공개키 32바이트 base64>[,...]      (전투 서버)
// 키 만들기: npm run keys:battle-ticket

export const TICKET_AUDIENCE = 'n3-battle';
export const TICKET_TTL_MS = 60_000;

const KEY_ID_PATTERN = /^[A-Za-z0-9_-]{1,32}$/;
// Ed25519 비밀키(seed 32바이트)를 PKCS#8 DER 로 감싸는 고정 머리말
const PKCS8_ED25519_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');

export interface SigningKey {
  keyId: string;
  privateKey: KeyObject;
}

/** "<key_id>:<base64 seed>" 를 읽는다. 형식이 틀리면 예외 (값은 메시지에 넣지 않음) */
export function parseSigningKey(value: string): SigningKey {
  const [keyId, encoded, ...rest] = value.split(':');
  const seed = Buffer.from(encoded ?? '', 'base64');
  if (rest.length > 0 || !KEY_ID_PATTERN.test(keyId ?? '') || seed.length !== 32) {
    throw new Error('BATTLE_TICKET_SIGNING_KEY 형식이 틀립니다 (<key_id>:<32바이트 base64>). npm run keys:battle-ticket 으로 만드세요');
  }
  const privateKey = createPrivateKey({ key: Buffer.concat([PKCS8_ED25519_PREFIX, seed]), format: 'der', type: 'pkcs8' });
  return { keyId, privateKey };
}

/** 비밀키에 대응하는 공개키 32바이트 (base64). 전투 서버 설정값을 만들 때 쓴다 */
export function publicKeyOf(key: SigningKey): string {
  const jwk = createPublicKey(key.privateKey).export({ format: 'jwk' });
  return Buffer.from(jwk.x!, 'base64url').toString('base64');
}

export function issueBattleTicket(
  key: SigningKey,
  roomId: string,
  playerId: string,
  now = Date.now(),
): MessageInitShape<typeof BattleTicketSchema> {
  const payload = toBinary(
    BattleTicketPayloadSchema,
    create(BattleTicketPayloadSchema, {
      audience: TICKET_AUDIENCE,
      roomId,
      playerId,
      issuedAtMs: BigInt(now),
      expiresAtMs: BigInt(now + TICKET_TTL_MS),
      ticketId: randomBytes(16).toString('base64url'),
    }),
  );
  return { payload, signature: sign(null, payload, key.privateKey), keyId: key.keyId };
}
