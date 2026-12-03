// 2인 커스텀 룸 시작 규칙 테스트 (HTTP 경유, DB 불필요).
// 입장 유저 준비 -> 방장 시작 요청일 때만 STARTED 로 넘어가는지 확인한다.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { create, fromBinary, toBinary, type DescMessage, type MessageInitShape } from '@bufbuild/protobuf';

process.env.INTERNAL_API_KEY ??= 'test-internal-key';

const { buildServer } = await import('../src/http/server.js');
const { PlayerRequestSchema, JoinRoomRequestSchema, SetReadyRequestSchema, RoomSchema, RoomState } = await import(
  '../src/generated/n3/v1/room_pb.js'
);
const { ErrorResponseSchema } = await import('../src/generated/n3/v1/common_pb.js');
const rooms = await import('../src/matchmaking/rooms.js');

const app = buildServer();
app.log.level = 'silent';
before(() => app.ready());
after(() => app.close());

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
  const schema = url === '/rooms/join' ? JoinRoomRequestSchema : url === '/rooms/ready' ? SetReadyRequestSchema : PlayerRequestSchema;
  const res = await post(url, schema as DescMessage, { playerId, ...extra } as never);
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

const start = (playerId: string) => post('/rooms/start', PlayerRequestSchema, { playerId });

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
  assert.equal(room.map, undefined);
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
    const { a, b } = await twoPlayers();
    const afterReady = await ok('/rooms/ready', b, { ready: true });
    assert.equal(afterReady.state, RoomState.WAITING);
    assert.equal(afterReady.map, undefined);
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
    const res = await post('/rooms/leave', PlayerRequestSchema, { playerId: b });
    assert.equal(res.statusCode, 204);
    assert.equal((await ok('/rooms/mine', a)).canStart, false);
    await expectRejected(a, 409, roomId);
  });

  test('퇴장 후 재입장한 유저는 다시 미준비', async () => {
    const { a, b, roomId } = await twoPlayers();
    await ok('/rooms/ready', b, { ready: true });
    await post('/rooms/leave', PlayerRequestSchema, { playerId: b });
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
    const res = await post('/rooms/ready', SetReadyRequestSchema, { playerId: a, ready: true });
    assert.equal(res.statusCode, 400);
  });

  test('입장 유저 준비 후 방장 시작: STARTED + 맵 확정, 전투 서버 조회 가능', async () => {
    const { a, b, roomId } = await twoPlayers();
    await ok('/rooms/ready', b, { ready: true });
    const started = await ok('/rooms/start', a);
    assert.equal(started.state, RoomState.STARTED);
    assert.equal(started.canStart, false);
    assert.ok(started.map, 'map must be generated');
    // 입장 유저도 폴링으로 같은 맵을 받는다
    const guestView = await ok('/rooms/mine', b);
    assert.equal(guestView.state, RoomState.STARTED);
    assert.deepEqual(guestView.map, started.map);
    // 기존 전투 흐름: 전투 서버용 조회에 잡힌다
    assert.equal(rooms.getStartedRoom(roomId).roomId, roomId);
  });

  test('시작 요청 중복: 전투 준비와 맵 생성은 한 번만', async () => {
    const { a, b, roomId } = await twoPlayers();
    await ok('/rooms/ready', b, { ready: true });
    const [r1, r2] = await Promise.all([start(a), start(a)]);
    assert.equal(r1.statusCode, 200);
    assert.equal(r2.statusCode, 200);
    const room = rooms.getStartedRoom(roomId);
    const { seed, map, startedAt } = room;
    const again = await ok('/rooms/start', a);
    assert.equal(room.seed, seed);
    assert.equal(room.map, map); // 같은 객체: 다시 생성되지 않음
    assert.equal(room.startedAt, startedAt);
    assert.deepEqual(fromBinary(RoomSchema, r1.rawPayload).map, again.map);
    assert.deepEqual(fromBinary(RoomSchema, r2.rawPayload).map, again.map);
  });

  test('시작 후 준비 취소는 방에 영향 없음', async () => {
    const { a, b } = await twoPlayers();
    await ok('/rooms/ready', b, { ready: true });
    const started = await ok('/rooms/start', a);
    const afterCancel = await ok('/rooms/ready', b, { ready: false });
    assert.equal(afterCancel.state, RoomState.STARTED);
    assert.deepEqual(afterCancel.map, started.map);
  });

  test('방에 없는 플레이어의 시작 요청: 404', async () => {
    const res = await start(`nobody-${randomUUID()}`);
    assert.equal(res.statusCode, 404);
  });
});
