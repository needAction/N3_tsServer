import { randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from 'node:crypto';

// 비밀번호는 원문을 저장하지 않고 scrypt 해시로 저장한다 (Node 기본 기능, 추가 패키지 없음).
// 저장 형식: scrypt$<N>$<r>$<p>$<salt base64>$<hash base64>
// 비용 값을 문자열에 함께 넣어 두므로, 나중에 값을 올려도 예전 해시를 그대로 확인할 수 있다.

const PREFIX = 'scrypt';
const COST: Required<Pick<ScryptOptions, 'N' | 'r' | 'p'>> = { N: 16384, r: 8, p: 1 };
const SALT_BYTES = 16;
const KEY_BYTES = 64;

function derive(password: string, salt: Buffer, options: ScryptOptions, keyLength: number): Promise<Buffer> {
  return new Promise((resolve, reject) =>
    scrypt(password, salt, keyLength, { ...options, maxmem: 64 * 1024 * 1024 }, (err, key) => (err ? reject(err) : resolve(key))),
  );
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SALT_BYTES);
  const key = await derive(password, salt, COST, KEY_BYTES);
  return [PREFIX, COST.N, COST.r, COST.p, salt.toString('base64'), key.toString('base64')].join('$');
}

/** 저장된 해시와 비밀번호가 맞는지 확인. 형식이 틀린 해시는 false */
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== PREFIX) return false;
  const [N, r, p] = parts.slice(1, 4).map(Number);
  const salt = Buffer.from(parts[4], 'base64');
  const expected = Buffer.from(parts[5], 'base64');
  if (![N, r, p].every((v) => Number.isInteger(v) && v > 0) || expected.length === 0) return false;
  const key = await derive(password, salt, { N, r, p }, expected.length);
  return timingSafeEqual(key, expected);
}
