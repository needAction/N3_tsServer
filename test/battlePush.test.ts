// 방 시작 시 메인 서버 -> 전투 서버 전투 정보 밀어 넣기: 응답별 처리(재시도·실패)와 방 상태.
// 전투 서버는 가짜 fetch / 가짜 pusher 로 흉내 낸다 (네트워크·DB 불필요).
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { after, afterEach, before, describe, test } from 'node:test';
import { create, fromBinary, toBinary } from '@bufbuild/protobuf';

process.env.INTERNAL_API_KEY ??= 'test-internal-key';

const { BattlePushError, httpBattleSetupPusher } = await import('../src/battle/setupPush.js');
const { buildServer } = await import('../src/http/server.js');
const rooms = await import('../src/matchmaking/rooms.js');
const { asPlayer } = await import('./helpers/asPlayer.js');
const { BattleSetupAckSchema, BattleSetupSchema, StageMapsSchema } = await import('../src/generated/n3/v1/internal_pb.js');
const { ErrorCode, ErrorResponseSchema } = await import('../src/generated/n3/v1/common_pb.js');
const { AcceptInviteRequestSchema, InviteRequestSchema, InviteSchema, JoinRoomRequestSchema, RoomSchema, RoomState, SetReadyRequestSchema } =
  await import('../src/generated/n3/v1/room_pb.js');

type Setup = import('../src/battle/setupPush.js').BattleSetup;

const silent = { info() {}, warn() {}, error() {} };
const sha = (data: Uint8Array) => new Uint8Array(createHash('sha256').update(data).digest());

function sampleSetup(): Setup {
  const mapData = new Uint8Array([1, 2, 3, 4]);
  return create(BattleSetupSchema, {
    roomId: randomUUID(),
    playerIds: ['a', 'b'],
    roomNo: 3,
    seed: 12345,
    mapData,
    mapSha256: sha(mapData),
    startedAtMs: 1n,
  });
}

/** 전투 서버 흉내: 받은 본문을 기록하고, 정해 둔 응답을 차례로 돌려준다 */
function fakeBattleServer(responses: Array<(setup: Setup) => Response | Promise<Response>>) {
  const received: Setup[] = [];
  const headers: Headers[] = [];
  const fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    const setup = fromBinary(BattleSetupSchema, new Uint8Array(init!.body as Buffer));
    received.push(setup);
    headers.push(new Headers(init!.headers));
    const next = responses[Math.min(received.length - 1, responses.length - 1)];
    return next(setup);
  }) as typeof globalThis.fetch;
  return { fetch, received, headers };
}

const ack = (roomId: string, hash: Uint8Array) => () =>
  new Response(Buffer.from(toBinary(BattleSetupAckSchema, create(BattleSetupAckSchema, { roomId, mapSha256: hash }))), { status: 200 });
// 받은 바이트로 직접 해시를 계산해 답하는 정상 전투 서버
const honest = (setup: Setup) => ack(setup.roomId, sha(setup.mapData))();
const status = (code: number, message = '') => () =>
  new Response(Buffer.from(toBinary(ErrorResponseSchema, create(ErrorResponseSchema, { message }))), { status: code });

function pusher(fetch: typeof globalThis.fetch, extra: { timeoutMs?: number } = {}) {
  return httpBattleSetupPusher({ url: 'http://battle:7780/', internalApiKey: 'k', log: silent, fetch, retryDelaysMs: [1, 1], ...extra });
}

describe('httpBattleSetupPusher 응답 처리', () => {
  test('200 + 맞는 ack: 한 번에 성공. 내부 키·protobuf 헤더를 보낸다', async () => {
    const battle = fakeBattleServer([honest]);
    const setup = sampleSetup();
    await pusher(battle.fetch).push(setup);
    assert.equal(battle.received.length, 1);
    assert.deepEqual(battle.received[0], setup);
    assert.equal(battle.headers[0].get('x-internal-key'), 'k');
    assert.equal(battle.headers[0].get('content-type'), 'application/x-protobuf');
  });

  test('스테이지 맵 해시: 다르면 다시 보내고, 맞거나 비어 있으면(예전 전투 서버) 성공', async () => {
    const base = sampleSetup();
    const second = new Uint8Array([5, 6]);
    const setup = create(BattleSetupSchema, {
      ...base,
      stage: create(StageMapsSchema, { stageId: 'stage_01', maps: [base.mapData, second].map((mapData, i) => ({ mapId: `stage_01_0${i + 1}`, mapData, mapSha256: sha(mapData) })) }),
    });
    const stageAck = (hashes: Uint8Array[]) => () =>
      new Response(Buffer.from(toBinary(BattleSetupAckSchema, create(BattleSetupAckSchema, { roomId: setup.roomId, mapSha256: setup.mapSha256, stageMapSha256: hashes }))), { status: 200 });
    const good = setup.stage!.maps.map((m) => sha(m.mapData));
    const battle = fakeBattleServer([stageAck([good[0], new Uint8Array(32)]), stageAck([good[0]]), stageAck(good)]);
    await pusher(battle.fetch).push(setup);
    assert.equal(battle.received.length, 3);
    const old = fakeBattleServer([honest]);
    await pusher(old.fetch).push(setup);
    assert.equal(old.received.length, 1);
  });

  test('ack 해시가 다르면(전달 중 손상) 다시 보내고, 맞으면 성공', async () => {
    const battle = fakeBattleServer([ack('x', new Uint8Array(32)), honest]);
    const setup = sampleSetup();
    // 첫 응답은 room_id·해시가 모두 다름 -> 재시도
    await pusher(battle.fetch).push(setup);
    assert.equal(battle.received.length, 2);
  });

  test('ack 를 읽을 수 없으면 재시도, 끝까지 안 되면 실패 (3번 시도)', async () => {
    const battle = fakeBattleServer([() => new Response(Buffer.from([0xff, 0xff, 0xff]), { status: 200 })]);
    await assert.rejects(pusher(battle.fetch).push(sampleSetup()), (err: InstanceType<typeof BattlePushError>) => err.retryable);
    assert.equal(battle.received.length, 3);
  });

  test('5xx·429·연결 실패는 재시도한다', async () => {
    let calls = 0;
    const flaky = (async (url: string | URL | Request, init?: RequestInit) => {
      calls++;
      if (calls === 1) throw new TypeError('fetch failed');
      if (calls === 2) return status(503)();
      return fakeBattleServer([honest]).fetch(url, init);
    }) as typeof globalThis.fetch;
    await pusher(flaky).push(sampleSetup());
    assert.equal(calls, 3);

    const busy = fakeBattleServer([status(429), honest]);
    await pusher(busy.fetch).push(sampleSetup());
    assert.equal(busy.received.length, 2);
  });

  test('400(데이터 확인 실패)·401(키 다름)·409(다른 내용으로 진행 중)는 재시도하지 않는다', async () => {
    for (const code of [400, 401, 409]) {
      const battle = fakeBattleServer([status(code, 'map_sha256 mismatch'), honest]);
      await assert.rejects(pusher(battle.fetch).push(sampleSetup()), (err: InstanceType<typeof BattlePushError>) => {
        assert.equal(err.retryable, false);
        assert.match(err.reason, new RegExp(`HTTP ${code} map_sha256 mismatch`));
        return true;
      });
      assert.equal(battle.received.length, 1, `HTTP ${code}`);
    }
  });

  test('응답이 없으면 시간 초과로 재시도한다', async () => {
    let calls = 0;
    const hang = ((_url: string | URL | Request, init?: RequestInit) => {
      calls++;
      return new Promise<Response>((_, reject) => init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason)));
    }) as typeof globalThis.fetch;
    await assert.rejects(pusher(hang, { timeoutMs: 20 }).push(sampleSetup()), (err: InstanceType<typeof BattlePushError>) =>
      /응답 없음/.test(err.reason),
    );
    assert.equal(calls, 3);
  });
});

describe('방 시작과 밀어 넣기', () => {
  const app = buildServer({ docs: false });
  app.log.level = 'silent';
  let pushed: Setup[] = [];
  let fail = false;

  before(async () => {
    await app.ready();
  });
  afterEach(() => {
    rooms.setBattleSetupPusher(undefined);
    rooms.resetForTests();
    pushed = [];
    fail = false;
  });
  after(async () => {
    await app.close();
  });

  function usePusher(delayMs = 0) {
    rooms.setBattleSetupPusher({
      async push(setup) {
        await new Promise((r) => setTimeout(r, delayMs));
        pushed.push(setup);
        if (fail) throw new BattlePushError('HTTP 400 test', false);
      },
    });
  }

  async function readyRoom() {
    const a = `a-${randomUUID()}`;
    const b = `b-${randomUUID()}`;
    const room = fromBinary(RoomSchema, (await asPlayer(app, a, '/rooms/create')).rawPayload);
    await asPlayer(app, b, '/rooms/join', JoinRoomRequestSchema, { roomId: room.roomId });
    await asPlayer(app, b, '/rooms/ready', SetReadyRequestSchema, { ready: true });
    return { a, b, room };
  }

  test('시작하면 전투 서버로 시드·방 번호·참가자·맵 해시를 보내고, 확인되면 STARTED', async () => {
    usePusher();
    const { a, b, room } = await readyRoom();
    const res = await asPlayer(app, a, '/rooms/start');
    assert.equal(res.statusCode, 200);
    assert.equal(fromBinary(RoomSchema, res.rawPayload).state, RoomState.STARTED);
    assert.equal(pushed.length, 1);
    const [setup] = pushed;
    const started = rooms.getStartedRoom(room.roomId);
    assert.equal(setup.roomId, room.roomId);
    assert.equal(setup.roomNo, room.roomNo);
    assert.deepEqual(setup.playerIds, [a, b]);
    assert.equal(setup.seed, started.seed);
    assert.deepEqual(setup.mapSha256, sha(setup.mapData));
    assert.equal(setup.startedAtMs, BigInt(started.startedAt));
  });

  test('전달 실패: 503 BATTLE_SERVER_UNAVAILABLE, 방은 WAITING 으로 돌아가고 다시 시작할 수 있다', async () => {
    usePusher();
    fail = true;
    const { a, room } = await readyRoom();
    const res = await asPlayer(app, a, '/rooms/start');
    assert.equal(res.statusCode, 503);
    assert.equal(fromBinary(ErrorResponseSchema, res.rawPayload).code, ErrorCode.BATTLE_SERVER_UNAVAILABLE);
    const mine = fromBinary(RoomSchema, (await asPlayer(app, a, '/rooms/mine')).rawPayload);
    assert.equal(mine.state, RoomState.WAITING);
    assert.equal(mine.canStart, true);
    assert.equal(rooms.findStartedRoom(room.roomId), undefined);
    // 입장권도 받을 수 없다
    assert.equal((await asPlayer(app, a, '/rooms/battle-ticket')).statusCode, 409);

    fail = false;
    assert.equal((await asPlayer(app, a, '/rooms/start')).statusCode, 200);
    assert.equal(pushed.length, 2);
    assert.ok(rooms.findStartedRoom(room.roomId));
  });

  test('보내는 중에 온 시작 요청은 같은 결과를 기다린다 (한 번만 보냄)', async () => {
    usePusher(30);
    const { a } = await readyRoom();
    const [r1, r2] = await Promise.all([asPlayer(app, a, '/rooms/start'), asPlayer(app, a, '/rooms/start')]);
    assert.equal(r1.statusCode, 200);
    assert.equal(r2.statusCode, 200);
    assert.equal(pushed.length, 1);
  });

  test('보내는 중인 방에는 새로 들어갈 수 없다', async () => {
    usePusher(30);
    const { a, room } = await readyRoom();
    const starting = asPlayer(app, a, '/rooms/start');
    await new Promise((r) => setTimeout(r, 5));
    const c = `c-${randomUUID()}`;
    assert.equal((await asPlayer(app, c, '/rooms/join', JoinRoomRequestSchema, { roomId: room.roomId })).statusCode, 404);
    assert.equal((await starting).statusCode, 200);
  });

  test('초대 수락 시 전달 실패: 503, 방은 지워지고 두 사람 모두 새 방을 만들 수 있다', async () => {
    usePusher();
    fail = true;
    const a = `a-${randomUUID()}`;
    const b = `b-${randomUUID()}`;
    await asPlayer(app, a, '/rooms/mine');
    const invite = fromBinary(InviteSchema, (await asPlayer(app, a, '/invites', InviteRequestSchema, { targetId: b })).rawPayload);
    const res = await asPlayer(app, b, '/invites/accept', AcceptInviteRequestSchema, { inviteId: invite.inviteId });
    assert.equal(res.statusCode, 503);
    assert.equal((await asPlayer(app, a, '/rooms/mine')).statusCode, 404);
    assert.equal((await asPlayer(app, b, '/rooms/create')).statusCode, 200);
  });
});
