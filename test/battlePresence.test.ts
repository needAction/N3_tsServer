import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { create, fromBinary, toBinary } from '@bufbuild/protobuf';
import { ErrorCode, ErrorResponseSchema } from '../src/generated/n3/v1/common_pb.js';
import { BattleSetupRequestSchema } from '../src/generated/n3/v1/internal_pb.js';
import { BattlePresenceSchema, BattlePresencePhase } from '../src/generated/n3/v1/internal_pb.js';
import * as rooms from '../src/matchmaking/rooms.js';

process.env.INTERNAL_API_KEY = 'presence-test-key';
const { buildInternalServer, buildServer } = await import('../src/http/server.js');
const internal = buildInternalServer();
internal.log.level = 'silent';
before(() => internal.ready());
beforeEach(() => {
  rooms.resetForTests();
  rooms.setStartedRoomStore(undefined);
});
after(() => internal.close());

function battle() {
  const now = Date.now();
  rooms.restoreStartedRoom({
    roomId: 'battle', roomNo: 1, hostId: 'host', playerIds: ['host', 'guest'],
    seed: 1, map: undefined, startedAt: now,
  });
  return now;
}
function report(phase: BattlePresencePhase, roomId = 'battle', key = 'presence-test-key') {
  return internal.inject({
    method: 'POST', url: '/internal/battles/presence',
    headers: { 'content-type': 'application/x-protobuf', 'x-internal-key': key },
    payload: Buffer.from(toBinary(BattlePresenceSchema, create(BattlePresenceSchema, { roomId, phase }))),
  });
}

test('없는 전투방과 없는 내부 경로의 오류 코드를 구분한다', async () => {
  const presence = await report(BattlePresencePhase.RUNNING, 'missing');
  const setup = await internal.inject({
    method: 'POST', url: '/internal/battles/setup',
    headers: { 'content-type': 'application/x-protobuf', 'x-internal-key': 'presence-test-key' },
    payload: Buffer.from(toBinary(BattleSetupRequestSchema, create(BattleSetupRequestSchema, { roomId: 'missing' }))),
  });
  for (const response of [presence, setup]) {
    assert.equal(response.statusCode, 404);
    assert.equal(fromBinary(ErrorResponseSchema, response.rawPayload).code, ErrorCode.BATTLE_NOT_FOUND);
  }
  const missing = await internal.inject({ method: 'POST', url: '/internal/battles/unknown' });
  assert.equal(missing.statusCode, 404);
  assert.equal(fromBinary(ErrorResponseSchema, missing.rawPayload).code, ErrorCode.NOT_FOUND);
  const publicApp = buildServer({ docs: false });
  publicApp.log.level = 'silent';
  try {
    const response = await publicApp.inject({ method: 'GET', url: '/unknown' });
    assert.equal(fromBinary(ErrorResponseSchema, response.rawPayload).code, ErrorCode.NOT_FOUND);
  } finally { await publicApp.close(); }
});

test('인증된 Internal 보고로 준비와 실제 진행 상태를 구분한다', async () => {
  battle();
  assert.equal((await report(BattlePresencePhase.PREPARED)).statusCode, 204);
  assert.equal(rooms.getStartedRoom('battle').battlePresence?.phase, 'prepared');
  assert.equal((await report(BattlePresencePhase.RUNNING)).statusCode, 204);
  assert.equal(rooms.getStartedRoom('battle').battlePresence?.phase, 'running');
  assert.equal((await report(BattlePresencePhase.PREPARED)).statusCode, 204);
  assert.equal(rooms.getStartedRoom('battle').battlePresence?.phase, 'running');
});

test('인증 오류·잘못된 상태·빈 ID·없는 방·대기방을 거절한다', async () => {
  battle();
  assert.equal((await report(BattlePresencePhase.RUNNING, 'battle', 'wrong')).statusCode, 401);
  assert.equal((await report(BattlePresencePhase.UNSPECIFIED)).statusCode, 400);
  assert.equal((await report(99 as BattlePresencePhase)).statusCode, 400);
  assert.equal((await report(BattlePresencePhase.RUNNING, '')).statusCode, 400);
  assert.equal((await report(BattlePresencePhase.RUNNING, 'missing')).statusCode, 404);
  rooms.touch('waiting');
  const waiting = rooms.createRoom('waiting');
  assert.equal((await report(BattlePresencePhase.RUNNING, waiting.roomId)).statusCode, 409);
  assert.equal(rooms.getStartedRoom('battle').battlePresence, undefined);
});

test('공개 포트에는 전투 상태 보고 API를 노출하지 않는다', async () => {
  const app = buildServer({ docs: false });
  app.log.level = 'silent';
  try {
    const result = await app.inject({ method: 'POST', url: '/internal/battles/presence' });
    assert.equal(result.statusCode, 404);
  } finally { await app.close(); }
});

test('준비 중 생존 신호 10초 경계에서 방·계정 인덱스·저장 사본을 정리한다', async () => {
  const now = battle();
  const removed: string[] = [];
  rooms.setStartedRoomStore({ save: async () => {}, remove: async id => { removed.push(id); } });
  rooms.reportBattlePresence('battle', 'prepared', now);
  rooms.expirePresence(now + 9_900);
  assert.ok(rooms.findStartedRoom('battle'));
  rooms.expirePresence(now + 10_000);
  assert.equal(rooms.findStartedRoom('battle'), undefined);
  assert.throws(() => rooms.getMyRoom('host'), { statusCode: 404 });
  assert.throws(() => rooms.getMyRoom('guest'), { statusCode: 404 });
  assert.deepEqual(removed, ['battle']);
  await Promise.resolve();
});

test('진행 중에는 59.9초까지 유지하고 60초에 정리한다', () => {
  const now = battle();
  rooms.reportBattlePresence('battle', 'running', now);
  rooms.expirePresence(now + rooms.BATTLE_PRESENCE_RUNNING_TIMEOUT_MS - 100);
  assert.ok(rooms.findStartedRoom('battle'));
  rooms.expirePresence(now + rooms.BATTLE_PRESENCE_RUNNING_TIMEOUT_MS);
  assert.equal(rooms.findStartedRoom('battle'), undefined);
});

test('늦은 PREPARED 보고가 RUNNING의 60초 정책을 되돌리지 않는다', () => {
  const now = battle();
  rooms.reportBattlePresence('battle', 'running', now);
  rooms.reportBattlePresence('battle', 'prepared', now + 2_000);
  rooms.expirePresence(now + 61_900);
  assert.equal(rooms.getStartedRoom('battle').battlePresence?.phase, 'running');
  rooms.expirePresence(now + 62_000);
  assert.equal(rooms.findStartedRoom('battle'), undefined);
});

test('클라이언트 생존 신호는 전투 서버의 생존 시간을 갱신하지 않는다', () => {
  const now = battle();
  rooms.reportBattlePresence('battle', 'running', now);
  rooms.touch('host', now + 9_000);
  rooms.expirePresence(now + 60_000);
  assert.equal(rooms.findStartedRoom('battle'), undefined);
});

test('전투 서버 생존 신호를 계속 받으면 클라이언트 신호 없이도 유지한다', () => {
  const now = battle();
  rooms.reportBattlePresence('battle', 'running', now);
  for (let elapsed = 3_000; elapsed <= 30_000; elapsed += 3_000)
    rooms.reportBattlePresence('battle', 'running', now + elapsed);
  assert.equal(rooms.getStartedRoom('battle').battlePresence?.lastSeenAt, now + 30_000);
});

test('이미 만료됐거나 종료된 방을 늦은 보고로 되살리지 않는다', () => {
  const now = battle();
  rooms.reportBattlePresence('battle', 'running', now);
  assert.throws(() => rooms.reportBattlePresence('battle', 'running', now + 60_000), { statusCode: 404 });
  battle();
  rooms.finishRoom(rooms.getStartedRoom('battle'));
  assert.throws(() => rooms.reportBattlePresence('battle', 'running'), { statusCode: 404 });
});

test('기존 미연동 전투 서버는 첫 보고 전까지 기존 1시간 보존 정책을 유지한다', () => {
  const now = battle();
  rooms.expirePresence(now + 10_000);
  assert.ok(rooms.findStartedRoom('battle'));
  rooms.expirePresence(now + rooms.BATTLE_TIMEOUT_MS + 1);
  assert.equal(rooms.findStartedRoom('battle'), undefined);
});

test('이전 전투방 만료가 같은 계정으로 만든 새 대기방 연결을 지우지 않는다', () => {
  const now = battle();
  rooms.reportBattlePresence('battle', 'prepared', now);
  rooms.touch('host', now + 9_000);
  const next = rooms.createRoom('host');
  rooms.expirePresence(now + 10_000);
  assert.equal(rooms.findStartedRoom('battle'), undefined);
  assert.equal(rooms.getMyRoom('host').roomId, next.roomId);
  assert.deepEqual(next.playerIds, ['host']);
  assert.throws(() => rooms.getMyRoom('guest'), { statusCode: 404 });
});

test('저장소 삭제 실패는 처리되지 않은 예외 없이 기록하고 메모리에서는 정리한다', async (t) => {
  const now = battle();
  const warning = t.mock.method(console, 'warn', () => {});
  rooms.setStartedRoomStore({
    save: async () => {},
    remove: async () => { throw new Error('테스트용 저장소 장애'); },
  });
  rooms.reportBattlePresence('battle', 'prepared', now);
  rooms.expirePresence(now + 10_000);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(rooms.findStartedRoom('battle'), undefined);
  assert.throws(() => rooms.getMyRoom('host'), { statusCode: 404 });
  assert.equal(warning.mock.callCount(), 2);
  assert.match(String(warning.mock.calls[0].arguments[0]), /단계 prepared, 마지막 신호 10초 전/);
  assert.equal(warning.mock.calls[1].arguments[1], 'battle');
});

test('전투 서버 요청이 완전히 끊겨도 서버 타이머가 전투방을 자동 정리한다', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: Date.now() });
  const app = buildServer({ docs: false });
  app.log.level = 'silent';
  try {
    await app.ready();
    const now = battle();
    rooms.reportBattlePresence('battle', 'running', now);
    t.mock.timers.tick(59_999);
    assert.ok(rooms.findStartedRoom('battle'));
    t.mock.timers.tick(1);
    assert.equal(rooms.findStartedRoom('battle'), undefined);
  } finally {
    await app.close();
    t.mock.timers.reset();
  }
});
