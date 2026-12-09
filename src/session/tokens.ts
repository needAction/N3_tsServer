import { createHash, randomBytes } from 'node:crypto';
import type { Collection } from 'mongodb';
import { getDb } from '../db/mongo.js';

// 액세스 토큰: 로그인에 성공할 때마다 새로 발급하는 불투명 랜덤 문자열.
// - 서버에는 원문이 아닌 SHA-256 해시만 저장한다 (DB 가 유출돼도 토큰으로 쓸 수 없음)
// - 한 아이디에 유효한 토큰은 하나: 새로 로그인하면 이전 토큰은 무효
// - 클라이언트는 메모리에만 두고, 다시 접속할 때는 다시 로그인해 새 토큰을 받는다

export const TOKEN_TTL_MS = 12 * 60 * 60_000;
const TOKEN_BYTES = 32;

export interface SessionDoc {
  _id: string; // 토큰 해시 (hex)
  playerId: string;
  expiresAt: Date;
}

export interface TokenStore {
  /** 이 아이디의 기존 토큰을 지우고 새 토큰을 저장 */
  replace(doc: SessionDoc): Promise<void>;
  find(tokenHash: string): Promise<SessionDoc | null>;
}

const hash = (token: string) => createHash('sha256').update(token).digest('hex');

/** 기본 저장소 (테스트, DB 없이 실행). 서버 시작 시 mongoTokenStore 로 바꾼다 */
export function memoryTokenStore(): TokenStore {
  const byHash = new Map<string, SessionDoc>();
  return {
    async replace(doc) {
      for (const [k, v] of byHash) if (v.playerId === doc.playerId) byHash.delete(k);
      byHash.set(doc._id, doc);
    },
    async find(tokenHash) {
      return byHash.get(tokenHash) ?? null;
    },
  };
}

export function sessionsCollection(): Collection<SessionDoc> {
  return getDb().collection<SessionDoc>('sessions');
}

export function mongoTokenStore(sessions: () => Collection<SessionDoc> = sessionsCollection): TokenStore {
  return {
    async replace(doc) {
      await sessions().deleteMany({ playerId: doc.playerId });
      await sessions().insertOne(doc);
    },
    async find(tokenHash) {
      return sessions().findOne({ _id: tokenHash });
    },
  };
}

/** 서버 시작 시 1회: 만료 토큰 자동 삭제(TTL), 아이디별 삭제용 인덱스 */
export async function ensureSessionIndexes(sessions: Collection<SessionDoc> = sessionsCollection()): Promise<void> {
  await sessions.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0, name: 'expiresAt_ttl' });
  await sessions.createIndex({ playerId: 1 }, { name: 'playerId' });
}

let store: TokenStore = memoryTokenStore();

export function setTokenStore(next: TokenStore): void {
  store = next;
}

export async function issueToken(playerId: string, now = Date.now()): Promise<{ token: string; expiresAt: number }> {
  const token = randomBytes(TOKEN_BYTES).toString('base64url');
  const expiresAt = now + TOKEN_TTL_MS;
  await store.replace({ _id: hash(token), playerId, expiresAt: new Date(expiresAt) });
  return { token, expiresAt };
}

/** 유효한 토큰이면 player_id, 아니면 undefined */
export async function verifyToken(token: string, now = Date.now()): Promise<string | undefined> {
  if (!token || token.length > 128) return undefined;
  const doc = await store.find(hash(token));
  if (!doc || doc.expiresAt.getTime() <= now) return undefined;
  return doc.playerId;
}
