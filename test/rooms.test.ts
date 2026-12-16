// 2인 커스텀 룸 시작 규칙 테스트 (HTTP 경유, DB 불필요).
// 입장 유저 준비 -> 방장 시작 요청일 때만 STARTED 로 넘어가는지 확인한다.
// 맵은 Room 응답에 없고, 전투 서버용 /internal/battles/setup 으로만 나가는지도 확인한다.
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID, verify } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { create, fromBinary, toBinary, type DescMessage, type MessageInitShape } from '@bufbuild/protobuf';

process.env.INTERNAL_API_KEY ??= 'test-internal-key';
// 테스트용 입장권 서명 키 (실행마다 새로 만듦)
const testKey = generateKeyPairSync('ed25519');
process.env.BATTLE_TICKET_SIGNING_KEY = `test:${Buffer.from(testKey.privateKey.export({ format: 'jwk' }).d!, 'base64url').toString('base64')}`;

const { buildInternalServer, buildServer } = await import('../src/http/server.js');
const { asPlayer, tokenOf } = await import('./helpers/asPlayer.js');
const { CreateRoomRequestSchema, JoinRoomRequestSchema, SetReadyRequestSchema, RoomSchema, RoomListSchema, RoomState } = await import(
  '../src/generated/n3/v1/room_pb.js'
);
const { ErrorResponseSchema } = await import('../src/generated/n3/v1/common_pb.js');
const { BattleSetupRequestSchema, BattleSetupSchema } = await import('../src/generated/n3/v1/internal_pb.js');
const rooms = await import('../src/matchmaking/rooms.js');
const { BattleTicketSchema, BattleTicketPayloadSchema } = await import('../src/generated/n3/v1/ticket_pb.js');
const { parseSigningKey, TICKET_AUDIENCE, TICKET_TTL_MS } = await import('../src/battle/tickets.js');

const app = buildServer();
app.log.level = 'silent';
const internalApp = buildInternalServer();
internalApp.log.level = 'silent';
before(() => Promise.all([app.ready(), internalApp.ready()]));
after(() => Promise.all([app.close(), internalApp.close()]));

test('요청 없이도 서버 타이머가 10초 만료 방을 정리한다', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: Date.now() });
  const timerApp = buildServer();
  timerApp.log.level = 'silent';
  try {
    await timerApp.ready();
    const id = `timer-${randomUUID()}`;
    rooms.touch(id);
    rooms.createRoom(id);
    t.mock.timers.tick(9_999);
    assert.equal(rooms.getMyRoom(id).hostId, id);
    t.mock.timers.tick(1);
    assert.throws(() => rooms.getMyRoom(id), { statusCode: 404 });
  } finally {
    await timerApp.close();
    t.mock.timers.reset();
  }
});

async function post<T extends DescMessage>(url: string, schema: T, body: MessageInitShape<T>) {
  const res = await app.inject({
    method: 'POST',
    url,
    headers: { 'content-type': 'application/x-protobuf' },
    payload: Buffer.from(toBinary(schema, create(schema, body))),
  });
  return res;
}

async function ok(url: string, playerId: string, extra: Record<string, unknown> = {}) {
  const schema = url === '/rooms/join' ? JoinRoomRequestSchema : url === '/rooms/ready' ? SetReadyRequestSchema : undefined;
  const res = await asPlayer(app, playerId, url, schema as DescMessage | undefined, extra as never);
  assert.equal(res.statusCode, 200, `${url} -> ${res.statusCode} ${errMsg(res.rawPayload)}`);
  return fromBinary(RoomSchema, res.rawPayload);
}

function errMsg(buf: Buffer): string {
  try {
    return fromBinary(ErrorResponseSchema, buf).message;
  } catch {
    return '';
  }
}

const start = (playerId: string) => asPlayer(app, playerId, '/rooms/start');

/** 전투 서버처럼 내부 API 로 참가자·맵 조회 */
async function battleSetup(roomId: string) {
  const res = await internalApp.inject({
    method: 'POST',
    url: '/internal/battles/setup',
    headers: { 'content-type': 'application/x-protobuf', 'x-internal-key': process.env.INTERNAL_API_KEY! },
    payload: Buffer.from(toBinary(BattleSetupRequestSchema, create(BattleSetupRequestSchema, { roomId }))),
  });
  return { status: res.statusCode, setup: res.statusCode === 200 ? fromBinary(BattleSetupSchema, res.rawPayload) : undefined };
}

/** Room 응답에는 맵(예전 필드 6)도 알 수 없는 필드도 없어야 한다 */
function assertNoMap(room: { $unknown?: unknown[] }) {
  assert.equal('map' in room, false);
  assert.equal(room.$unknown, undefined);
}

/** 방장 a 가 방을 만들고 b 가 입장한 상태 */
async function twoPlayers() {
  const a = `host-${randomUUID()}`;
  const b = `guest-${randomUUID()}`;
  const created = await ok('/rooms/create', a);
  const joined = await ok('/rooms/join', b, { roomId: created.roomId });
  return { a, b, roomId: created.roomId, joined };
}

async function expectRejected(playerId: string, status: number, roomId: string) {
  const res = await start(playerId);
  assert.equal(res.statusCode, status, errMsg(res.rawPayload));
  const room = await ok('/rooms/mine', playerId);
  assert.equal(room.roomId, roomId);
  assert.equal(room.state, RoomState.WAITING);
  assertNoMap(room);
  assert.equal((await battleSetup(roomId)).status, 404); // 시작 전이라 전투 서버도 맵을 받을 수 없다
}

describe('2인 커스텀 룸 시작 규칙', () => {
  test('방장 혼자일 때: 시작 버튼 비활성, 시작 요청 409', async () => {
    const a = `host-${randomUUID()}`;
    const room = await ok('/rooms/create', a);
    assert.equal(room.canStart, false);
    await expectRejected(a, 409, room.roomId);
  });

  test('입장 직후 입장 유저는 미준비, 시작 요청 409', async () => {
    const { a, b, roomId, joined } = await twoPlayers();
    assert.equal(joined.state, RoomState.WAITING);
    assert.equal(joined.members.find((m) => m.playerId === b)?.ready, false);
    assert.equal(joined.canStart, false);
    await expectRejected(a, 409, roomId);
  });

  test('입장 유저 준비: WAITING 유지 + 버튼 활성화', async () => {
    const { a, b, roomId } = await twoPlayers();
    const afterReady = await ok('/rooms/ready', b, { ready: true });
    assert.equal(afterReady.state, RoomState.WAITING);
    assert.equal((await battleSetup(roomId)).status, 404);
    assert.equal(afterReady.canStart, true);
    // 방장이 폴링으로 받는 응답에도 반영된다
    const hostView = await ok('/rooms/mine', a);
    assert.equal(hostView.canStart, true);
    assert.equal(hostView.state, RoomState.WAITING);
  });

  test('준비 취소 직후: 버튼 비활성, 시작 요청 409', async () => {
    const { a, b, roomId } = await twoPlayers();
    await ok('/rooms/ready', b, { ready: true });
    const cancelled = await ok('/rooms/ready', b, { ready: false });
    assert.equal(cancelled.canStart, false);
    await expectRejected(a, 409, roomId);
  });

  test('입장 유저 퇴장 직후: 버튼 비활성, 시작 요청 409', async () => {
    const { a, b, roomId } = await twoPlayers();
    await ok('/rooms/ready', b, { ready: true });
    const res = await asPlayer(app, b, '/rooms/leave');
    assert.equal(res.statusCode, 204);
    assert.equal((await ok('/rooms/mine', a)).canStart, false);
    await expectRejected(a, 409, roomId);
  });

  test('퇴장 후 재입장한 유저는 다시 미준비', async () => {
    const { a, b, roomId } = await twoPlayers();
    await ok('/rooms/ready', b, { ready: true });
    await asPlayer(app, b, '/rooms/leave');
    const rejoined = await ok('/rooms/join', b, { roomId });
    assert.equal(rejoined.members.find((m) => m.playerId === b)?.ready, false);
    await expectRejected(a, 409, roomId);
  });

  test('입장 유저가 직접 시작 요청: 준비 전후 모두 403', async () => {
    const { b, roomId } = await twoPlayers();
    await expectRejected(b, 403, roomId);
    await ok('/rooms/ready', b, { ready: true });
    await expectRejected(b, 403, roomId);
  });

  test('방장은 준비 요청을 보내지 않는다: /rooms/ready 400', async () => {
    const { a } = await twoPlayers();
    const res = await asPlayer(app, a, '/rooms/ready', SetReadyRequestSchema, { ready: true });
    assert.equal(res.statusCode, 400);
  });

  test('입장 유저 준비 후 방장 시작: STARTED, 맵은 전투 서버로만 전달', async () => {
    const { a, b, roomId } = await twoPlayers();
    await ok('/rooms/ready', b, { ready: true });
    const started = await ok('/rooms/start', a);
    assert.equal(started.state, RoomState.STARTED);
    assert.equal(started.canStart, false);
    assertNoMap(started);
    // 입장 유저는 폴링으로 STARTED 만 확인한다 (맵 없음)
    const guestView = await ok('/rooms/mine', b);
    assert.equal(guestView.state, RoomState.STARTED);
    assertNoMap(guestView);
    // 전투 서버는 내부 API 로 참가자와 생성된 맵을 받는다
    const { status, setup } = await battleSetup(roomId);
    assert.equal(status, 200);
    assert.deepEqual(setup!.playerIds, [a, b]);
    assert.ok(setup!.seed > 0, 'seed must be delivered to the battle server');
    assert.equal(setup!.mapSha256.length, 32, 'map hash must be delivered to the battle server');
    assert.ok(rooms.getStartedRoom(roomId).map, 'map must be generated');
  });

  test('시작 요청 중복: 전투 준비와 맵 생성은 한 번만', async () => {
    const { a, b, roomId } = await twoPlayers();
    await ok('/rooms/ready', b, { ready: true });
    const [r1, r2] = await Promise.all([start(a), start(a)]);
    assert.equal(r1.statusCode, 200);
    assert.equal(r2.statusCode, 200);
    const room = rooms.getStartedRoom(roomId);
    const { seed, map, startedAt } = room;
    const first = await battleSetup(roomId);
    await ok('/rooms/start', a);
    assert.equal(room.seed, seed);
    assert.equal(room.map, map); // 같은 객체: 다시 생성되지 않음
    assert.equal(room.startedAt, startedAt);
    assert.deepEqual((await battleSetup(roomId)).setup, first.setup);
  });

  test('시작 후 준비 취소는 방에 영향 없음', async () => {
    const { a, b, roomId } = await twoPlayers();
    await ok('/rooms/ready', b, { ready: true });
    await ok('/rooms/start', a);
    const { map } = rooms.getStartedRoom(roomId);
    const afterCancel = await ok('/rooms/ready', b, { ready: false });
    assert.equal(afterCancel.state, RoomState.STARTED);
    assert.equal(rooms.getStartedRoom(roomId).map, map);
  });

  test('방에 없는 플레이어의 시작 요청: 404', async () => {
    const res = await start(`nobody-${randomUUID()}`);
    assert.equal(res.statusCode, 404);
  });
});

describe('방 API 인증', () => {
  const noBody = (url: string, headers: Record<string, string> = {}) => app.inject({ method: url === '/rooms' ? 'GET' : 'POST', url, headers });

  test('토큰이 없거나 틀리면 401', async () => {
    for (const url of ['/rooms', '/rooms/create', '/rooms/start', '/rooms/mine', '/rooms/leave', '/invites/list']) {
      assert.equal((await noBody(url)).statusCode, 401, url);
      assert.equal((await noBody(url, { authorization: 'Bearer wrong-token' })).statusCode, 401, url);
      assert.equal((await noBody(url, { authorization: 'Basic abc' })).statusCode, 401, url);
    }
  });

  test('본문에 남의 아이디(예전 player_id 필드)를 넣어도 토큰 주인으로 처리', async () => {
    const a = `host-${randomUUID()}`;
    const b = `guest-${randomUUID()}`;
    const victim = `victim-${randomUUID()}`;
    const created = await ok('/rooms/create', a);
    // 예전 JoinRoomRequest{player_id(1): victim, room_id(2)} 바이너리
    const legacy = Buffer.concat([
      Buffer.from([0x0a, Buffer.byteLength(victim)]),
      Buffer.from(victim),
      Buffer.from(toBinary(JoinRoomRequestSchema, create(JoinRoomRequestSchema, { roomId: created.roomId }))),
    ]);
    const res = await app.inject({
      method: 'POST',
      url: '/rooms/join',
      headers: { 'content-type': 'application/x-protobuf', authorization: `Bearer ${await tokenOf(b)}` },
      payload: legacy,
    });
    assert.equal(res.statusCode, 200);
    const ids = fromBinary(RoomSchema, res.rawPayload).members.map((m) => m.playerId);
    assert.deepEqual(ids, [a, b]);
  });
});

describe('전투 입장권 (/rooms/battle-ticket)', () => {
  const ticket = (playerId: string) => asPlayer(app, playerId, '/rooms/battle-ticket');

  test('시작된 방의 참가자: 공개키로 확인되는 1회용 입장권', async () => {
    const { a, b, roomId } = await twoPlayers();
    await ok('/rooms/ready', b, { ready: true });
    await ok('/rooms/start', a);

    const before = Date.now();
    const res = await ticket(b);
    assert.equal(res.statusCode, 200, errMsg(res.rawPayload));
    const t = fromBinary(BattleTicketSchema, res.rawPayload);
    assert.equal(t.keyId, 'test');
    assert.ok(verify(null, t.payload, testKey.publicKey, t.signature), 'signature');

    const p = fromBinary(BattleTicketPayloadSchema, t.payload);
    assert.equal(p.audience, TICKET_AUDIENCE);
    assert.equal(p.roomId, roomId);
    assert.equal(p.playerId, b);
    assert.ok(Number(p.issuedAtMs) >= before);
    assert.equal(Number(p.expiresAtMs - p.issuedAtMs), TICKET_TTL_MS);

    // 다시 받으면 다른 입장권 (재접속마다 새로 받음)
    const again = fromBinary(BattleTicketPayloadSchema, fromBinary(BattleTicketSchema, (await ticket(b)).rawPayload).payload);
    assert.notEqual(again.ticketId, p.ticketId);
  });

  test('payload 를 바꾸면 서명이 맞지 않는다', async () => {
    const { a, b } = await twoPlayers();
    await ok('/rooms/ready', b, { ready: true });
    await ok('/rooms/start', a);
    const t = fromBinary(BattleTicketSchema, (await ticket(a)).rawPayload);
    const forged = toBinary(BattleTicketPayloadSchema, { ...fromBinary(BattleTicketPayloadSchema, t.payload), playerId: 'someone_else' });
    assert.equal(verify(null, forged, testKey.publicKey, t.signature), false);
  });

  test('전투 중 메인 서버로 요청이 없어도 시작된 방에 남아 입장권을 다시 받는다 (전투 서버 재시작 대비)', async () => {
    const { a, b, roomId } = await twoPlayers();
    await ok('/rooms/ready', b, { ready: true });
    await ok('/rooms/start', a);

    rooms.expirePresence(Date.now() + 10_000); // 접속 끊김 기준(10초) 이상 아무 요청 없음
    for (const p of [a, b]) {
      assert.equal((await ok('/rooms/mine', p)).roomId, roomId);
      assert.equal((await ticket(p)).statusCode, 200);
    }
  });

  test('대기 중인 방은 요청이 끊기면 내보낸다 (입장 유저 퇴장, 방장이면 방 삭제)', async () => {
    const { a, b, roomId } = await twoPlayers();
    await ok('/rooms/mine', a);
    const now = Date.now();
    rooms.touch(a, now + 9_000); // 방장은 10초 전에 생존 신호를 보냄
    rooms.expirePresence(now + 10_000); // 참가자만 10초 이상 끊김
    const room = await ok('/rooms/mine', a);
    assert.deepEqual(room.members.map((m) => m.playerId), [a]);
    assert.equal((await asPlayer(app, b, '/rooms/mine')).statusCode, 404);

    rooms.expirePresence(now + 20_000); // 방장도 끊김
    assert.equal((await asPlayer(app, a, '/rooms/mine')).statusCode, 404);
    assert.equal((await battleSetup(roomId)).status, 404);
  });

  test('대기 중인 방 409, 방에 없음 404, 토큰 없음 401', async () => {
    const { a } = await twoPlayers();
    assert.equal((await ticket(a)).statusCode, 409);
    assert.equal((await ticket(`nobody-${randomUUID()}`)).statusCode, 404);
    assert.equal((await app.inject({ method: 'POST', url: '/rooms/battle-ticket' })).statusCode, 401);
  });

  test('서명 키 형식 검사', () => {
    for (const bad of ['', 'nokey', 'k1:short', 'bad id:' + Buffer.alloc(32).toString('base64'), 'k1:a:b']) {
      assert.throws(() => parseSigningKey(bad), /BATTLE_TICKET_SIGNING_KEY/, bad);
    }
    assert.equal(parseSigningKey('k1:' + Buffer.alloc(32, 1).toString('base64')).keyId, 'k1');
  });
});

describe('내부 API 분리', () => {
  test('공개 서버에는 /internal/* 가 없다 (올바른 키여도 404)', async () => {
    for (const url of ['/internal/battles/setup', '/internal/battles/result', '/internal/battles/abort']) {
      const res = await app.inject({
        method: 'POST',
        url,
        headers: { 'content-type': 'application/x-protobuf', 'x-internal-key': process.env.INTERNAL_API_KEY! },
        payload: Buffer.alloc(0),
      });
      assert.equal(res.statusCode, 404, url);
    }
  });

  test('내부 서버에는 방·로그인 API 가 없다', async () => {
    for (const url of ['/rooms/create', '/auth/login', '/rooms/battle-ticket']) {
      assert.equal((await internalApp.inject({ method: 'POST', url })).statusCode, 404, url);
    }
  });
});

describe('2인 전용: 두 사람 외에는 들어올 수 없다', () => {
  test('대기 중인 방이 2명이면 세 번째 입장 400, 목록에서도 빠짐', async () => {
    const { roomId } = await twoPlayers();
    const third = `third-${randomUUID()}`;
    const res = await asPlayer(app, third, '/rooms/join', JoinRoomRequestSchema, { roomId });
    assert.equal(res.statusCode, 400, errMsg(res.rawPayload));
    const list = fromBinary(RoomListSchema, (await app.inject({ method: 'GET', url: '/rooms', headers: { authorization: `Bearer ${await tokenOf(third)}` } })).rawPayload);
    assert.equal(list.rooms.some((r) => r.roomId === roomId), false);
  });

  test('시작된 방: 입장 404, 참가자가 아니면 입장권도 못 받음, 전투 서버 명단은 두 사람뿐', async () => {
    const { a, b, roomId } = await twoPlayers();
    await ok('/rooms/ready', b, { ready: true });
    await ok('/rooms/start', a);
    const third = `third-${randomUUID()}`;
    assert.equal((await asPlayer(app, third, '/rooms/join', JoinRoomRequestSchema, { roomId })).statusCode, 404);
    assert.equal((await asPlayer(app, third, '/rooms/battle-ticket')).statusCode, 404);
    const { setup } = await battleSetup(roomId);
    assert.deepEqual(setup!.playerIds, [a, b]);
  });
});

describe('방 제목·번호', () => {
  const createWith = (playerId: string, title: string) => asPlayer(app, playerId, '/rooms/create', CreateRoomRequestSchema, { title });
  const list = async (playerId: string) =>
    fromBinary(RoomListSchema, (await app.inject({ method: 'GET', url: '/rooms', headers: { authorization: `Bearer ${await tokenOf(playerId)}` } })).rawPayload).rooms;

  test('제목은 앞뒤 공백·제어 문자를 정리해 저장하고 목록에도 나온다', async () => {
    const a = `host-${randomUUID()}`;
    const res = await createWith(a, '  한 판\n하실 분  ');
    assert.equal(res.statusCode, 200, errMsg(res.rawPayload));
    const room = fromBinary(RoomSchema, res.rawPayload);
    assert.equal(room.title, '한 판 하실 분');
    assert.equal((await list(a)).find((r) => r.roomId === room.roomId)?.title, '한 판 하실 분');
  });

  test('본문 없이 만들면 제목 없음, 20자 넘으면 400 (20자는 허용)', async () => {
    assert.equal((await ok('/rooms/create', `host-${randomUUID()}`)).title, '');
    assert.equal((await createWith(`host-${randomUUID()}`, '가'.repeat(20))).statusCode, 200);
    const tooLong = await createWith(`host-${randomUUID()}`, '가'.repeat(21));
    assert.equal(tooLong.statusCode, 400, errMsg(tooLong.rawPayload));
  });

  test('번호는 지금 있는 방끼리 겹치지 않고, 방이 없어지면 그 번호를 다시 쓴다', async () => {
    const a = `host-${randomUUID()}`;
    const first = await ok('/rooms/create', a);
    assert.ok(first.roomNo >= 1);
    const numbers = (await list(a)).map((r) => r.roomNo);
    assert.equal(new Set(numbers).size, numbers.length);
    assert.deepEqual(numbers, [...numbers].sort((x, y) => x - y)); // 번호 순

    await asPlayer(app, a, '/rooms/leave');
    const again = await ok('/rooms/create', `host-${randomUUID()}`);
    assert.equal(again.roomNo, first.roomNo);
  });
});
