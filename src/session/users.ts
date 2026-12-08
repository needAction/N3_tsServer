import { MongoServerError, type Collection } from 'mongodb';
import { getDb } from '../db/mongo.js';
import { hashPassword, verifyPassword } from './password.js';

// MongoDB users 컬렉션. 지금은 아이디와 비밀번호(해시)만 둔다.
export interface UserDoc {
  _id: string; // 아이디. _id 라서 중복 가입은 DB 가 막는다 (동시 가입 포함)
  passwordHash: string; // 원문이 아닌 scrypt 해시 (password.ts)
}

export const ID_PATTERN = /^[A-Za-z0-9_]{4,20}$/;
export const PASSWORD_MIN = 8;
export const PASSWORD_MAX = 64;

export type RegisterResult = 'ok' | 'id_taken' | 'invalid_id' | 'invalid_password';
export type LoginResult = 'ok' | 'invalid_id' | 'invalid_password';

const DUPLICATE_KEY_ERROR = 11000;

export function usersCollection(): Collection<UserDoc> {
  return getDb().collection<UserDoc>('users');
}

export function isValidId(id: string): boolean {
  return ID_PATTERN.test(id);
}

export function isValidPassword(password: string): boolean {
  // 길이는 글자 수(코드 포인트) 기준
  const length = [...password].length;
  return length >= PASSWORD_MIN && length <= PASSWORD_MAX;
}

export async function registerUser(
  id: string,
  password: string,
  users: Collection<UserDoc> = usersCollection(),
): Promise<RegisterResult> {
  if (!isValidId(id)) return 'invalid_id';
  if (!isValidPassword(password)) return 'invalid_password';
  try {
    await users.insertOne({ _id: id, passwordHash: await hashPassword(password) });
    return 'ok';
  } catch (err) {
    if (err instanceof MongoServerError && err.code === DUPLICATE_KEY_ERROR) return 'id_taken';
    throw err;
  }
}

/**
 * 아이디가 없으면 invalid_id, 비밀번호가 틀리면 invalid_password.
 * 두 경우를 구분해 알려 주면 아이디 존재 여부가 드러난다. 개발 단계 결정이며 출시 전 다시 검토한다.
 */
export async function loginUser(
  id: string,
  password: string,
  users: Collection<UserDoc> = usersCollection(),
): Promise<LoginResult> {
  if (!isValidId(id)) return 'invalid_id';
  const user = await users.findOne({ _id: id });
  if (!user) return 'invalid_id';
  return (await verifyPassword(password, user.passwordHash)) ? 'ok' : 'invalid_password';
}
