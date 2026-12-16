// 전투 결과 보고(/internal/battles/result) 재시도 동작 통합 테스트.
// 실제 MongoDB(MONGO_URI, 기본 mongodb://localhost:27017)에 임시 DB를 만들고 끝나면 지운다.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { create, fromBinary, toBinary } from '@bufbuild/protobuf';
import type { Collection } from 'mongodb';

process.env.MONGO_DB = `n3_test_${randomUUID().replaceAll('-', '')}`;
process.env.INTERNAL_API_KEY = 'test-internal-key';

// 환경 변수를 먼저 정한 뒤 config 를 읽도록 동적 import
const { connectMongo, closeMongo, getDb } = await import('../src/db/mongo.js');
const { buildInternalServer } = await import('../src/http/server.js');
const { BattleAbortReason, BattleAbortSchema, BattleResultSchema } = await import('../src/generated/n3/v1/internal_pb.js');
const { ErrorCode, ErrorResponseSchema } = await import('../src/generated/n3/v1/common_pb.js');
const rooms = await import('../src/matchmaking/rooms.js');
const { saveBattleResult, battleResultsCollection } = await import('../src/matchmaking/battleResults.js');
type BattleResultDoc = import('../src/matchmaking/battleResults.js').BattleResultDoc;

const app = buildInternalServer(); // 결과 보고는 내부 API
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

/** 두 명이 들어간 시작된 방을 만든다 */
async function startRoom(): Promise<{ roomId: string; a: string; b: string }> {
  const a = `p-${randomUUID()}`;
  const b = `p-${randomUUID()}`;
  const room = rooms.createRoom(a);
  rooms.joinRoom(b, room.roomId);
  rooms.setReady(b, true);
  await rooms.startRoom(a);
  assert.equal(room.state, 'started');
  return { roomId: room.roomId, a, b };
}

function report(roomId: string, winnerIds: string[], key = 'test-internal-key') {
  return app.inject({
    method: 'POST',
    url: '/internal/battles/result',
    headers: { 'content-type': 'application/x-protobuf', 'x-internal-key': key },
    payload: Buffer.from(toBinary(BattleResultSchema, create(BattleResultSchema, { roomId, winnerIds }))),
  });
}

function abort(roomId: string, reason: number, detail = '') {
  return app.inject({
    method: 'POST',
    url: '/internal/battles/abort',
    headers: { 'content-type': 'application/x-protobuf', 'x-internal-key': 'test-internal-key' },
    payload: Buffer.from(toBinary(BattleAbortSchema, create(BattleAbortSchema, { roomId, reason, detail }))),
  });
}

function countResults(roomId: string): Promise<number> {
  return battleResultsCollection().countDocuments({ _id: roomId });
}

describe('POST /internal/battles/result', () => {
  test('최초 보고: 검증 후 저장하고 204, 방은 정리된다', async () => {
    const { roomId, a, b } = await startRoom();
    const res = await report(roomId, [a]);
    assert.equal(res.statusCode, 204);

    const saved = await battleResultsCollection().findOne({ _id: roomId });
    assert.ok(saved);
    assert.deepEqual(saved.winnerIds, [a]);
    assert.deepEqual(saved.playerIds, [a, b]);
    assert.ok(saved.seed > 0);
    assert.equal(rooms.findStartedRoom(roomId), undefined);
  });

  test('참가자가 아닌 승자는 400, 저장하지 않고 방을 남긴다', async () => {
    const { roomId } = await startRoom();
    const res = await report(roomId, ['stranger']);
    assert.equal(res.statusCode, 400);
    assert.equal(await countResults(roomId), 0);
    assert.ok(rooms.findStartedRoom(roomId));
  });

  test('동일 결과 재전송(응답 유실 가정): 204, 문서는 한 건', async () => {
    const { roomId, a, b } = await startRoom();
    assert.equal((await report(roomId, [a, b])).statusCode, 204);
    assert.equal((await report(roomId, [a, b])).statusCode, 204);
    assert.equal((await report(roomId, [b, a])).statusCode, 204); // 순서만 다른 같은 결과
    assert.equal(await countResults(roomId), 1);
  });

  test('무승부(빈 승자) 재전송도 204', async () => {
    const { roomId } = await startRoom();
    assert.equal((await report(roomId, [])).statusCode, 204);
    assert.equal((await report(roomId, [])).statusCode, 204);
  });

  test('다른 결과 재전송: 409, 저장된 결과는 바뀌지 않는다', async () => {
    const { roomId, a, b } = await startRoom();
    assert.equal((await report(roomId, [a])).statusCode, 204);

    for (const winners of [[b], [], [a, b]]) {
      const res = await report(roomId, winners);
      assert.equal(res.statusCode, 409);
      const body = fromBinary(ErrorResponseSchema, res.rawPayload);
      assert.equal(body.code, ErrorCode.BAD_REQUEST);
    }
    const saved = await battleResultsCollection().findOne({ _id: roomId });
    assert.deepEqual(saved?.winnerIds, [a]);
    assert.equal(await countResults(roomId), 1);
  });

  test('시작된 방도 저장된 결과도 없으면 404', async () => {
    const res = await report(randomUUID(), []);
    assert.equal(res.statusCode, 404);
    assert.equal(fromBinary(ErrorResponseSchema, res.rawPayload).code, ErrorCode.BATTLE_NOT_FOUND);
  });

  test('x-internal-key 가 틀리면 401, 저장하지 않는다', async () => {
    const { roomId, a } = await startRoom();
    const res = await report(roomId, [a], 'wrong-key');
    assert.equal(res.statusCode, 401);
    assert.equal(await countResults(roomId), 0);
    assert.ok(rooms.findStartedRoom(roomId));
  });

  test('동시 보고(같은 결과): 모두 204, 문서는 한 건', async () => {
    const { roomId, a } = await startRoom();
    const responses = await Promise.all(Array.from({ length: 8 }, () => report(roomId, [a])));
    assert.deepEqual(
      responses.map((r) => r.statusCode),
      Array(8).fill(204),
    );
    assert.equal(await countResults(roomId), 1);
  });

  test('동시 보고(다른 결과): 하나만 저장되고 나머지는 409', async () => {
    const { roomId, a, b } = await startRoom();
    const [ra, rb] = await Promise.all([report(roomId, [a]), report(roomId, [b])]);
    assert.deepEqual([ra.statusCode, rb.statusCode].sort(), [204, 409]);

    const saved = await battleResultsCollection().findOne({ _id: roomId });
    assert.deepEqual(saved?.winnerIds, ra.statusCode === 204 ? [a] : [b]);
    assert.equal(await countResults(roomId), 1);
  });
});

describe('saveBattleResult', () => {
  /** 실제 컬렉션을 감싸 insertOne 동작만 바꾼다 */
  function withInsert(
    insertOne: (real: Collection<BattleResultDoc>, doc: BattleResultDoc) => Promise<unknown>,
  ): Collection<BattleResultDoc> {
    const real = battleResultsCollection();
    return new Proxy(real, {
      get(target, prop, receiver) {
        if (prop === 'insertOne') return (doc: BattleResultDoc) => insertOne(real, doc);
        const value = Reflect.get(target, prop, receiver);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
  }

  test('두 요청이 모두 방 검증을 통과한 뒤 동시에 insert 해도 한 건만 저장 (중복 키 경로)', async () => {
    const { roomId, a } = await startRoom();
    // 두 호출 모두 첫 await(insertOne) 전에 방 조회를 마치므로 반드시 둘 다 insert 를 시도한다
    await Promise.all([saveBattleResult(roomId, [a]), saveBattleResult(roomId, [a])]);
    assert.equal(await countResults(roomId), 1);
    assert.equal(rooms.findStartedRoom(roomId), undefined);
  });

  test('같은 조건에서 결과가 다르면 한쪽은 409', async () => {
    const { roomId, a, b } = await startRoom();
    const settled = await Promise.allSettled([saveBattleResult(roomId, [a]), saveBattleResult(roomId, [b])]);
    assert.equal(settled.filter((s) => s.status === 'fulfilled').length, 1);
    const rejected = settled.find((s) => s.status === 'rejected');
    assert.ok(rejected && rejected.status === 'rejected');
    assert.equal(rejected.reason.statusCode, 409);
    assert.equal(await countResults(roomId), 1);
  });

  test('저장 실패: 에러를 던지고 방을 남겨 재시도하면 저장된다', async () => {
    const { roomId, a } = await startRoom();
    const failing = withInsert(async () => {
      throw new Error('simulated mongo failure');
    });
    await assert.rejects(saveBattleResult(roomId, [a], failing), /simulated mongo failure/);
    assert.equal(await countResults(roomId), 0);
    assert.ok(rooms.findStartedRoom(roomId));

    assert.equal((await report(roomId, [a])).statusCode, 204);
    assert.equal(await countResults(roomId), 1);
  });

  test('저장은 됐는데 확인 응답이 유실(드라이버 에러): 방이 남고, 재시도는 중복 키로 성공 처리', async () => {
    const { roomId, a } = await startRoom();
    const lostAck = withInsert(async (real, doc) => {
      await real.insertOne(doc);
      throw new Error('simulated network error after write');
    });
    await assert.rejects(saveBattleResult(roomId, [a], lostAck));
    assert.ok(rooms.findStartedRoom(roomId));

    assert.equal((await report(roomId, [a])).statusCode, 204);
    assert.equal(await countResults(roomId), 1);
    assert.equal(rooms.findStartedRoom(roomId), undefined);
  });
});

describe('POST /internal/battles/abort', () => {
  test('맵 로드 실패: 204, 방은 지워지고 전적은 남기지 않는다', async () => {
    const { roomId, a } = await startRoom();
    const res = await abort(roomId, BattleAbortReason.LOAD_FAILED, `${a}: 전투 씬 준비 실패`);
    assert.equal(res.statusCode, 204);
    assert.equal(rooms.findStartedRoom(roomId), undefined);
    assert.ok(rooms.createRoom(a)); // 참가자는 바로 새 방을 만들 수 있다
    rooms.leaveRoom(a);
    assert.equal(await countResults(roomId), 0);
  });

  test('전원 이탈: 204, 재전송도 204 (이미 정리된 방)', async () => {
    const { roomId } = await startRoom();
    assert.equal((await abort(roomId, BattleAbortReason.ALL_LEFT)).statusCode, 204);
    assert.equal((await abort(roomId, BattleAbortReason.ALL_LEFT)).statusCode, 204);
    assert.equal(await countResults(roomId), 0);
  });

  test('결과가 이미 저장된 방의 무산 보고: 204, 결과는 그대로', async () => {
    const { roomId, a } = await startRoom();
    assert.equal((await report(roomId, [a])).statusCode, 204);
    assert.equal((await abort(roomId, BattleAbortReason.ALL_LEFT)).statusCode, 204);
    assert.equal(await countResults(roomId), 1);
  });

  test('사유가 UNSPECIFIED 면 400, 방은 남는다', async () => {
    const { roomId } = await startRoom();
    assert.equal((await abort(roomId, BattleAbortReason.UNSPECIFIED)).statusCode, 400);
    assert.ok(rooms.findStartedRoom(roomId));
  });
});
