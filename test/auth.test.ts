// 회원가입(/auth/register), 로그인(/auth/login) 통합 테스트.
// 실제 MongoDB(MONGO_URI, 기본 mongodb://localhost:27017)에 임시 DB를 만들고 끝나면 지운다.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { create, fromBinary, toBinary, type DescMessage, type MessageInitShape } from '@bufbuild/protobuf';

process.env.MONGO_DB = `n3_test_${randomUUID().replaceAll('-', '')}`;
process.env.INTERNAL_API_KEY = 'test-internal-key';

const { connectMongo, closeMongo, getDb } = await import('../src/db/mongo.js');
const { buildServer } = await import('../src/http/server.js');
const { parseTrustProxy } = await import('../src/config/index.js');
const { usersCollection } = await import('../src/session/users.js');
const { hashPassword, verifyPassword } = await import('../src/session/password.js');
const tokens = await import('../src/session/tokens.js');
const { ErrorCode, ErrorResponseSchema } = await import('../src/generated/n3/v1/common_pb.js');
const { LoginError, LoginRequestSchema, LoginResponseSchema, RegisterError, RegisterRequestSchema, RegisterResponseSchema } =
  await import('../src/generated/n3/v1/auth_pb.js');

// 빈도 제한은 아래 '요청 빈도 제한' 에서 따로 확인하고, 나머지 테스트에서는 넉넉하게 둔다
const roomy = { limit: 10_000, windowMs: 60_000 };
const app = buildServer({ docs: false, authRateLimits: { loginPerIp: roomy, loginPerId: roomy, registerPerIp: roomy } });
app.log.level = 'silent';

before(async () => {
  await connectMongo();
  await app.ready();
});

after(async () => {
  await getDb().dropDatabase();
  await app.close();
  await closeMongo();
});

async function post<Req extends DescMessage, Res extends DescMessage>(
  url: string,
  reqSchema: Req,
  body: MessageInitShape<Req>,
  resSchema: Res,
) {
  const res = await app.inject({
    method: 'POST',
    url,
    headers: { 'content-type': 'application/x-protobuf' },
    payload: Buffer.from(toBinary(reqSchema, create(reqSchema, body))),
  });
  assert.equal(res.statusCode, 200);
  return fromBinary(resSchema, res.rawPayload);
}

const register = (id: string, password: string) =>
  post('/auth/register', RegisterRequestSchema, { id, password }, RegisterResponseSchema).then((r) => r.error);
const loginFull = (id: string, password: string) => post('/auth/login', LoginRequestSchema, { id, password }, LoginResponseSchema);
const login = (id: string, password: string) => loginFull(id, password).then((r) => r.error);

/** 테스트마다 겹치지 않는 아이디 (20자 이내) */
const newId = () => `u_${randomUUID().replaceAll('-', '').slice(0, 16)}`;

describe('비밀번호 해시', () => {
  test('원문과 다르고, 같은 비밀번호도 매번 다른 해시', async () => {
    const a = await hashPassword('password123');
    const b = await hashPassword('password123');
    assert.notEqual(a, b);
    assert.ok(!a.includes('password123'));
    assert.ok(await verifyPassword('password123', a));
    assert.ok(!(await verifyPassword('password124', a)));
  });

  test('형식이 틀린 해시는 false', async () => {
    assert.equal(await verifyPassword('x', 'plain-text'), false);
    assert.equal(await verifyPassword('x', 'scrypt$a$b$c$d$e'), false);
  });
});

describe('POST /auth/register', () => {
  test('가입 성공: DB 에는 해시만 저장', async () => {
    const id = newId();
    assert.equal(await register(id, 'password123'), RegisterError.UNSPECIFIED);
    const saved = await usersCollection().findOne({ _id: id });
    assert.ok(saved);
    assert.deepEqual(Object.keys(saved).sort(), ['_id', 'passwordHash']);
    assert.match(saved.passwordHash, /^scrypt\$/);
    assert.ok(!saved.passwordHash.includes('password123'));
  });

  test('이미 있는 아이디: 1, 기존 비밀번호는 그대로', async () => {
    const id = newId();
    await register(id, 'password123');
    assert.equal(await register(id, 'otherpass99'), RegisterError.ID_TAKEN);
    assert.equal(await login(id, 'password123'), LoginError.UNSPECIFIED);
  });

  test('동시 가입: 하나만 성공', async () => {
    const id = newId();
    const results = await Promise.all(Array.from({ length: 5 }, () => register(id, 'password123')));
    assert.equal(results.filter((r) => r === RegisterError.UNSPECIFIED).length, 1);
    assert.equal(results.filter((r) => r === RegisterError.ID_TAKEN).length, 4);
    assert.equal(await usersCollection().countDocuments({ _id: id }), 1);
  });

  test('아이디 형식이 틀리면 2', async () => {
    for (const id of ['', 'abc', 'a'.repeat(21), 'has space', '한글아이디', 'bad-dash']) {
      assert.equal(await register(id, 'password123'), RegisterError.INVALID_ID, id);
    }
  });

  test('비밀번호 형식이 틀리면 3', async () => {
    for (const password of ['', 'short77', 'p'.repeat(65)]) {
      assert.equal(await register(newId(), password), RegisterError.INVALID_PASSWORD);
    }
  });
});

describe('POST /auth/login', () => {
  test('성공: 0', async () => {
    const id = newId();
    await register(id, 'password123');
    assert.equal(await login(id, 'password123'), LoginError.UNSPECIFIED);
  });

  test('없는 아이디: 1', async () => {
    assert.equal(await login(newId(), 'password123'), LoginError.INVALID_ID);
    assert.equal(await login('', 'password123'), LoginError.INVALID_ID);
  });

  test('비밀번호가 틀림: 2', async () => {
    const id = newId();
    await register(id, 'password123');
    assert.equal(await login(id, 'password124'), LoginError.INVALID_PASSWORD);
    assert.equal(await login(id, ''), LoginError.INVALID_PASSWORD);
  });

  test('아이디는 대소문자를 구분한다', async () => {
    const id = `Ab_${randomUUID().replaceAll('-', '').slice(0, 10)}`;
    await register(id, 'password123');
    assert.equal(await login(id.toLowerCase(), 'password123'), LoginError.INVALID_ID);
  });
});

describe('액세스 토큰', () => {
  before(async () => {
    tokens.setTokenStore(tokens.mongoTokenStore());
    await tokens.ensureSessionIndexes();
  });
  after(() => tokens.setTokenStore(tokens.memoryTokenStore()));

  test('로그인 성공 시 토큰과 만료 시각, 실패 시 없음', async () => {
    const id = newId();
    await register(id, 'password123');
    const before = Date.now();
    const ok = await loginFull(id, 'password123');
    assert.ok(ok.accessToken.length >= 40);
    assert.ok(Number(ok.expiresAtMs) >= before + tokens.TOKEN_TTL_MS);
    assert.equal(await tokens.verifyToken(ok.accessToken), id);

    const bad = await loginFull(id, 'password124');
    assert.equal(bad.accessToken, '');
    assert.equal(bad.expiresAtMs, 0n);
  });

  test('다시 로그인하면 새 토큰만 유효하고, DB 에는 해시만 한 건', async () => {
    const id = newId();
    await register(id, 'password123');
    const first = (await loginFull(id, 'password123')).accessToken;
    const second = (await loginFull(id, 'password123')).accessToken;
    assert.notEqual(first, second);
    assert.equal(await tokens.verifyToken(first), undefined);
    assert.equal(await tokens.verifyToken(second), id);

    const docs = await tokens.sessionsCollection().find({ playerId: id }).toArray();
    assert.equal(docs.length, 1);
    assert.notEqual(docs[0]._id, second);
    assert.ok(!JSON.stringify(docs).includes(second));
  });

  test('만료된 토큰과 형식이 틀린 토큰은 거부', async () => {
    const { token, expiresAt } = await tokens.issueToken(newId());
    assert.equal(await tokens.verifyToken(token, expiresAt), undefined);
    assert.equal(await tokens.verifyToken(''), undefined);
    assert.equal(await tokens.verifyToken('x'.repeat(200)), undefined);
  });
});

describe('요청 빈도 제한·본문 검사', () => {
  const tight = buildServer({
    docs: false,
    authRateLimits: {
      loginPerIp: { limit: 5, windowMs: 60_000 },
      loginPerId: { limit: 2, windowMs: 60_000 },
      registerPerIp: { limit: 2, windowMs: 60_000 },
    },
  });
  tight.log.level = 'silent';
  before(() => tight.ready());
  after(() => tight.close());

  const send = (url: string, payload: Buffer, ip = '10.0.0.1') =>
    tight.inject({ method: 'POST', url, remoteAddress: ip, headers: { 'content-type': 'application/x-protobuf' }, payload });
  const loginBody = (id: string) => Buffer.from(toBinary(LoginRequestSchema, create(LoginRequestSchema, { id, password: 'wrong-pass1' })));

  test('같은 아이디로 로그인 시도가 많으면 429 (다른 아이디는 계속 가능)', async () => {
    const id = newId();
    assert.equal((await send('/auth/login', loginBody(id))).statusCode, 200);
    assert.equal((await send('/auth/login', loginBody(id))).statusCode, 200);
    const limited = await send('/auth/login', loginBody(id));
    assert.equal(limited.statusCode, 429);
    assert.equal(fromBinary(ErrorResponseSchema, limited.rawPayload).code, ErrorCode.TOO_MANY_REQUESTS);
    assert.equal((await send('/auth/login', loginBody(newId()))).statusCode, 200);
  });

  test('같은 IP 에서 가입이 많으면 429, 다른 IP 는 가능', async () => {
    const body = () => Buffer.from(toBinary(RegisterRequestSchema, create(RegisterRequestSchema, { id: newId(), password: 'password123' })));
    assert.equal((await send('/auth/register', body(), '10.0.0.2')).statusCode, 200);
    assert.equal((await send('/auth/register', body(), '10.0.0.2')).statusCode, 200);
    assert.equal((await send('/auth/register', body(), '10.0.0.2')).statusCode, 429);
    assert.equal((await send('/auth/register', body(), '10.0.0.3')).statusCode, 200);
  });

  test('프록시를 믿지 않으면(기본) X-Forwarded-For 로 IP 를 바꿔도 같은 IP 로 센다', async () => {
    const body = () => Buffer.from(toBinary(RegisterRequestSchema, create(RegisterRequestSchema, { id: newId(), password: 'password123' })));
    const spoof = (fake: string) =>
      tight.inject({ method: 'POST', url: '/auth/register', remoteAddress: '10.0.0.7', headers: { 'content-type': 'application/x-protobuf', 'x-forwarded-for': fake }, payload: body() });
    assert.equal((await spoof('1.1.1.1')).statusCode, 200);
    assert.equal((await spoof('2.2.2.2')).statusCode, 200);
    assert.equal((await spoof('3.3.3.3')).statusCode, 429);
  });

  test('protobuf 가 아닌 본문 400, 너무 긴 문자열 400, 8KB 넘는 본문 413', async () => {
    assert.equal((await send('/auth/login', Buffer.from([0xff, 0xff, 0xff]), '10.0.0.4')).statusCode, 400);
    const longId = Buffer.from(toBinary(LoginRequestSchema, create(LoginRequestSchema, { id: 'a'.repeat(300), password: 'x' })));
    assert.equal((await send('/auth/login', longId, '10.0.0.5')).statusCode, 400);
    assert.equal((await send('/auth/login', Buffer.alloc(9 * 1024, 0x0a), '10.0.0.6')).statusCode, 413);
  });
});

describe('TRUST_PROXY (앞단 프록시 신뢰)', () => {
  test('설정값 해석: 비움·false 는 끔, 숫자는 단계 수, 그 외는 IP·대역 목록, true 는 거부', () => {
    assert.equal(parseTrustProxy(undefined), false);
    assert.equal(parseTrustProxy(' false '), false);
    assert.equal(parseTrustProxy('1'), 1);
    assert.deepEqual(parseTrustProxy('10.0.0.5, 10.0.1.0/24'), ['10.0.0.5', '10.0.1.0/24']);
    assert.throws(() => parseTrustProxy('true'), /TRUST_PROXY/);
  });

  test('믿는 프록시에서 온 요청만 X-Forwarded-For 의 IP 로 센다', async () => {
    const proxied = buildServer({ docs: false, trustProxy: ['10.9.9.9'], authRateLimits: { loginPerIp: { limit: 1, windowMs: 60_000 }, loginPerId: { limit: 100, windowMs: 60_000 }, registerPerIp: { limit: 1, windowMs: 60_000 } } });
    proxied.log.level = 'silent';
    await proxied.ready();
    try {
      const body = () => Buffer.from(toBinary(RegisterRequestSchema, create(RegisterRequestSchema, { id: newId(), password: 'password123' })));
      const via = (remoteAddress: string, client: string) =>
        proxied.inject({ method: 'POST', url: '/auth/register', remoteAddress, headers: { 'content-type': 'application/x-protobuf', 'x-forwarded-for': client }, payload: body() });
      // 프록시(10.9.9.9) 경유: 접속자마다 따로 센다
      assert.equal((await via('10.9.9.9', '1.1.1.1')).statusCode, 200);
      assert.equal((await via('10.9.9.9', '2.2.2.2')).statusCode, 200);
      assert.equal((await via('10.9.9.9', '1.1.1.1')).statusCode, 429);
      // 프록시가 아닌 곳에서 헤더를 붙여 보내면 헤더를 무시하고 실제 주소로 센다
      assert.equal((await via('10.0.0.8', '3.3.3.3')).statusCode, 200);
      assert.equal((await via('10.0.0.8', '4.4.4.4')).statusCode, 429);
    } finally {
      await proxied.close();
    }
  });

  test('숫자(단계 수)면 바로 앞 프록시가 넘긴 IP 를 쓴다', async () => {
    const hop = buildServer({ docs: false, trustProxy: 1, authRateLimits: { loginPerIp: { limit: 1, windowMs: 60_000 }, loginPerId: { limit: 100, windowMs: 60_000 }, registerPerIp: { limit: 1, windowMs: 60_000 } } });
    hop.log.level = 'silent';
    await hop.ready();
    try {
      const body = () => Buffer.from(toBinary(RegisterRequestSchema, create(RegisterRequestSchema, { id: newId(), password: 'password123' })));
      const via = (client: string) =>
        hop.inject({ method: 'POST', url: '/auth/register', remoteAddress: '10.9.9.10', headers: { 'content-type': 'application/x-protobuf', 'x-forwarded-for': client }, payload: body() });
      assert.equal((await via('5.5.5.5')).statusCode, 200);
      assert.equal((await via('6.6.6.6')).statusCode, 200);
      assert.equal((await via('5.5.5.5')).statusCode, 429);
    } finally {
      await hop.close();
    }
  });
});
