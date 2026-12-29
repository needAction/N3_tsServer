// 시작된 방 저장(started_rooms) 통합 테스트: 메인 서버를 다시 시작해도 전투 setup·결과 보고가 이어지는지.
// 실제 MongoDB(MONGO_URI, 기본 mongodb://localhost:27017)에 임시 DB를 만들고 끝나면 지운다.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, afterEach, before, describe, test } from 'node:test';
import { Binary } from 'mongodb';
import { create, fromBinary, toBinary, type DescMessage, type MessageInitShape } from '@bufbuild/protobuf';

process.env.MONGO_DB = `n3_test_${randomUUID().replaceAll('-', '')}`;
process.env.INTERNAL_API_KEY = 'test-internal-key';

const { connectMongo, closeMongo, getDb } = await import('../src/db/mongo.js');
const { buildInternalServer, buildServer } = await import('../src/http/server.js');
const rooms = await import('../src/matchmaking/rooms.js');
const { mongoStartedRoomStore, ensureStartedRoomIndexes, restoreStartedRooms, startedRoomsCollection } = await import(
  '../src/matchmaking/startedRooms.js'
);
const { battleResultsCollection } = await import('../src/matchmaking/battleResults.js');
const { asPlayer } = await import('./helpers/asPlayer.js');
const { JoinRoomRequestSchema, SetReadyRequestSchema, InviteRequestSchema, InviteSchema, AcceptInviteRequestSchema, RoomSchema, RoomState } =
  await import('../src/generated/n3/v1/room_pb.js');
const { BattleSetupRequestSchema, BattleSetupSchema, BattleStageRequestSchema, BattleResultSchema } = await import('../src/generated/n3/v1/internal_pb.js');

const { ContentSet, loadContent, setContent } = await import('../src/content/store.js');
const { config } = await import('../src/config/index.js');

const app = buildServer({ docs: false });
app.log.level = 'silent';
const internalApp = buildInternalServer();
internalApp.log.level = 'silent';

before(async () => {
  await connectMongo();
  rooms.setStartedRoomStore(mongoStartedRoomStore());
  await ensureStartedRoomIndexes();
  await app.ready();
  await internalApp.ready();
});

afterEach(() => rooms.resetForTests());

after(async () => {
  rooms.setStartedRoomStore(undefined);
  await getDb().dropDatabase();
  await app.close();
  await internalApp.close();
  await closeMongo();
});

async function call<Req extends DescMessage>(url: string, schema: Req, body: MessageInitShape<Req>, internal = false) {
  return (internal ? internalApp : app).inject({
    method: 'POST',
    url,
    headers: { 'content-type': 'application/x-protobuf', ...(internal && { 'x-internal-key': 'test-internal-key' }) },
    payload: Buffer.from(toBinary(schema, create(schema, body))),
  });
}

/** 방 매칭으로 두 사람이 들어간 방을 시작하고 room_id 를 돌려준다 */
async function startViaRoom(): Promise<{ roomId: string; a: string; b: string }> {
  const a = `a-${randomUUID()}`;
  const b = `b-${randomUUID()}`;
  const created = fromBinary(RoomSchema, (await asPlayer(app, a, '/rooms/create')).rawPayload);
  await asPlayer(app, b, '/rooms/join', JoinRoomRequestSchema, { roomId: created.roomId });
  await asPlayer(app, b, '/rooms/ready', SetReadyRequestSchema, { ready: true });
  const res = await asPlayer(app, a, '/rooms/start');
  assert.equal(res.statusCode, 200);
  assert.equal(fromBinary(RoomSchema, res.rawPayload).state, RoomState.STARTED);
  return { roomId: created.roomId, a, b };
}

const setup = (roomId: string) => call('/internal/battles/setup', BattleSetupRequestSchema, { roomId }, true);
const report = (roomId: string, winnerIds: string[]) => call('/internal/battles/result', BattleResultSchema, { roomId, winnerIds }, true);

describe('started_rooms', () => {
  test('방이 시작되면 저장된다 (만료 = 시작 + 1시간, 맵은 보낸 바이트 그대로)', async () => {
    const { roomId, a, b } = await startViaRoom();
    const doc = await startedRoomsCollection().findOne({ _id: roomId });
    assert.ok(doc);
    assert.deepEqual(doc.playerIds, [a, b]);
    assert.equal(doc.hostId, a);
    assert.ok(doc.seed > 0);
    assert.ok(doc.roomNo > 0);
    assert.deepEqual(doc.maps, []); // 이 테스트는 맵 콘텐츠를 읽지 않는다 (빈 맵)
    assert.equal(doc.expiresAt.getTime() - doc.startedAt.getTime(), rooms.BATTLE_TIMEOUT_MS);
  });

  test('시작 요청을 다시 보내도 저장된 내용(시드)은 그대로', async () => {
    const { roomId, a } = await startViaRoom();
    const before = await startedRoomsCollection().findOne({ _id: roomId });
    assert.equal((await asPlayer(app, a, '/rooms/start')).statusCode, 200);
    const again = await startedRoomsCollection().findOne({ _id: roomId });
    assert.equal(again?.seed, before?.seed);
    assert.equal(await startedRoomsCollection().countDocuments({ _id: roomId }), 1);
  });

  test('초대 수락으로 시작된 방도 저장된다', async () => {
    const a = `a-${randomUUID()}`;
    const b = `b-${randomUUID()}`;
    await asPlayer(app, a, '/rooms/mine'); // a 접속 상태로 만들기 (404 무시)
    const invite = fromBinary(InviteSchema, (await asPlayer(app, a, '/invites', InviteRequestSchema, { targetId: b })).rawPayload);
    const res = await asPlayer(app, b, '/invites/accept', AcceptInviteRequestSchema, { inviteId: invite.inviteId });
    assert.equal(res.statusCode, 200);
    const room = fromBinary(RoomSchema, res.rawPayload);
    assert.ok(await startedRoomsCollection().findOne({ _id: room.roomId }));
  });

  test('재시작 후: 되살린 방으로 setup·결과 보고가 이어지고, 결과 저장 뒤 사본이 지워진다', async () => {
    const { roomId, a, b } = await startViaRoom();
    const seed = (await startedRoomsCollection().findOne({ _id: roomId }))!.seed;

    rooms.resetForTests(); // 메인 서버 재시작
    assert.equal((await setup(roomId)).statusCode, 404);
    assert.ok((await restoreStartedRooms()) >= 1);

    const res = await setup(roomId);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(fromBinary(BattleSetupSchema, res.rawPayload).playerIds, [a, b]);

    // 플레이어도 자기 방이 STARTED 인 것을 다시 본다
    const mine = await asPlayer(app, b, '/rooms/mine');
    assert.equal(fromBinary(RoomSchema, mine.rawPayload).state, RoomState.STARTED);

    assert.equal((await report(roomId, [a])).statusCode, 204);
    const saved = await battleResultsCollection().findOne({ _id: roomId });
    assert.equal(saved?.seed, seed);
    assert.equal(await startedRoomsCollection().countDocuments({ _id: roomId }), 0);

    assert.equal((await report(roomId, [a])).statusCode, 204); // 같은 결과 재전송은 그대로 204
  });

  test('재시작 후: 콘텐츠가 바뀌어도 시작할 때의 맵·플레이어·몬스터 정의를 그대로 보낸다', async () => {
    setContent(await loadContent(config.contentDir));
    try {
      const { roomId } = await startViaRoom();
      const before = (await setup(roomId)).rawPayload;
      const sent = fromBinary(BattleSetupSchema, before);
      const stage = () => call('/internal/battles/stage', BattleStageRequestSchema, { roomId, stageId: 'stage_02' }, true);
      const stage2 = await stage();
      assert.equal(stage2.statusCode, 200);
      assert.ok(sent.playerInfo && sent.monsterInfo);
      setContent(new ContentSet(new Map())); // 재시작 뒤 콘텐츠가 달라진 상황
      rooms.resetForTests();
      await restoreStartedRooms();
      const again = fromBinary(BattleSetupSchema, (await setup(roomId)).rawPayload);
      // 방 번호는 다른 테스트가 남긴 방과 겹치면 새로 매겨지므로 비교하지 않는다
      assert.deepEqual({ ...again, roomNo: 0 }, { ...sent, roomNo: 0 });
      assert.deepEqual((await stage()).rawPayload, stage2.rawPayload); // 다음 스테이지 맵도 시작할 때 그대로
    } finally {
      setContent(undefined);
    }
  });

  test('재시작 후: 맵 하나만 저장하던 예전 형식의 방도 되살린다', async () => {
    const { roomId } = await startViaRoom();
    await startedRoomsCollection().updateOne({ _id: roomId }, { $unset: { maps: 1 }, $set: { mapId: 'stage_01_01', mapData: new Binary(new Uint8Array([1, 2, 3])) } });
    rooms.resetForTests();
    await restoreStartedRooms();
    const sent = fromBinary(BattleSetupSchema, (await setup(roomId)).rawPayload);
    assert.deepEqual([...sent.mapData], [1, 2, 3]);
    assert.deepEqual(sent.stage?.maps.map((m) => m.mapId), ['stage_01_01']);
  });

  test('만료된 방은 되살리지 않는다', async () => {
    const { roomId } = await startViaRoom();
    rooms.resetForTests();
    const later = new Date(Date.now() + rooms.BATTLE_TIMEOUT_MS + 1000);
    await restoreStartedRooms(startedRoomsCollection(), later);
    assert.equal(rooms.findStartedRoom(roomId), undefined);
  });

  test('TTL 인덱스가 있다', async () => {
    const indexes = await startedRoomsCollection().indexes();
    const ttl = indexes.find((i) => i.name === 'expiresAt_ttl');
    assert.equal(ttl?.expireAfterSeconds, 0);
  });
});
