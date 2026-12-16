import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import * as rooms from '../src/matchmaking/rooms.js';

beforeEach(() => rooms.resetForTests());

test('10초 경계에서 방장 방과 참가자 연결을 함께 정리한다', () => {
  rooms.touch('host', 0);
  const room = rooms.createRoom('host');
  rooms.touch('guest', 0);
  rooms.joinRoom('guest', room.roomId);
  rooms.expirePresence(9_999);
  assert.equal(rooms.getMyRoom('host').roomId, room.roomId);
  rooms.expirePresence(10_000);
  assert.equal(rooms.listRooms().length, 0);
  assert.throws(() => rooms.getMyRoom('host'), { statusCode: 404 });
  assert.throws(() => rooms.getMyRoom('guest'), { statusCode: 404 });
  // 계정→방 인덱스가 남아 새 방 생성을 막지 않아야 한다.
  rooms.touch('host', 10_001);
  assert.doesNotThrow(() => rooms.createRoom('host'));
});

test('만료된 계정의 재접속 신호로 이전 방이 되살아나지 않는다', () => {
  rooms.touch('host', 0);
  rooms.createRoom('host');
  rooms.touch('host', 10_000);
  assert.throws(() => rooms.getMyRoom('host'), { statusCode: 404 });
  assert.equal(rooms.listRooms().length, 0);
});

test('로비 목록용 접속 갱신은 룸 생존 시간을 연장하지 않는다', () => {
  rooms.touch('host', 0);
  rooms.createRoom('host');
  for (let now = 2_000; now < 10_000; now += 2_000) rooms.touch('host', now, false);
  rooms.expirePresence(10_000);
  assert.throws(() => rooms.getMyRoom('host'), { statusCode: 404 });
});

test('참가자만 끊기면 방장을 보존하고 참가자의 준비 상태를 제거한다', () => {
  rooms.touch('host', 0);
  const room = rooms.createRoom('host');
  rooms.touch('guest', 0);
  rooms.joinRoom('guest', room.roomId);
  rooms.setReady('guest', true);
  rooms.touch('host', 9_000);
  rooms.expirePresence(10_000);
  assert.deepEqual(room.playerIds, ['host']);
  assert.equal(room.ready.has('guest'), false);
  assert.equal(rooms.canStart(room), false);
  assert.throws(() => rooms.getMyRoom('guest'), { statusCode: 404 });
  assert.equal(rooms.getMyRoom('host').roomId, room.roomId);
});

test('정상 생존 신호가 유지되면 방을 지우지 않는다', () => {
  rooms.touch('host', 0);
  const room = rooms.createRoom('host');
  for (let now = 1_000; now <= 30_000; now += 1_000) {
    rooms.touch('host', now);
    rooms.expirePresence(now);
  }
  assert.equal(rooms.getMyRoom('host').roomId, room.roomId);
});

test('만료 검사는 가장 빠른 만료 시각에만 하고, 늦춰진 기록은 일찍 지우지 않는다', () => {
  assert.equal(rooms.nextExpiryForTests(), Infinity); // 기록이 없으면 검사 예정도 없음
  rooms.touch('host', 0);
  rooms.createRoom('host');
  assert.equal(rooms.nextExpiryForTests(), 10_000);
  rooms.touch('host', 5_000); // 만료가 15초로 늦춰짐. 예정 시각은 그대로 두었다가 그때 다시 계산
  assert.equal(rooms.nextExpiryForTests(), 10_000);
  rooms.touch(undefined, 10_000); // 예정 시각 도달: 검사하지만 host 는 아직 살아 있음
  assert.equal(rooms.getMyRoom('host').hostId, 'host');
  assert.equal(rooms.nextExpiryForTests(), 15_000);
  rooms.touch(undefined, 14_999); // 예정 시각 전: 검사하지 않음
  assert.equal(rooms.getMyRoom('host').hostId, 'host');
  rooms.touch(undefined, 15_000);
  assert.throws(() => rooms.getMyRoom('host'), { statusCode: 404 });
  assert.equal(rooms.nextExpiryForTests(), Infinity);
});

test('더 이른 만료가 생기면 예정 시각을 앞당긴다 (전투방 1시간 → 준비 중 10초)', () => {
  rooms.restoreStartedRoom({ roomId: 'b', roomNo: 1, hostId: 'h', playerIds: ['h', 'g'], seed: 1, map: undefined, startedAt: 0 });
  assert.equal(rooms.nextExpiryForTests(), rooms.BATTLE_TIMEOUT_MS + 1);
  rooms.reportBattlePresence('b', 'prepared', 1_000);
  assert.equal(rooms.nextExpiryForTests(), 11_000);
});

test('요청이 끊기면 마지막 신호 10초 뒤 타이머 한 번으로 정리한다', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  try {
    rooms.touch('host', 0);
    rooms.createRoom('host');
    for (let now = 3_000; now <= 30_000; now += 3_000) {
      t.mock.timers.tick(3_000); // 그 사이 예정 시각이 와도 신호가 있으면 유지
      rooms.touch('host', now);
    }
    t.mock.timers.tick(9_999);
    assert.equal(rooms.getMyRoom('host').hostId, 'host');
    t.mock.timers.tick(1);
    assert.throws(() => rooms.getMyRoom('host'), { statusCode: 404 });
  } finally {
    t.mock.timers.reset();
  }
});
