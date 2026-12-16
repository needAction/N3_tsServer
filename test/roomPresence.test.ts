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
