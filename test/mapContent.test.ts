// 기획 맵 콘텐츠(content/n3.v1.MapDefinition)가 방 시작 → 전투 정보(BattleSetup)로 전투 서버에 그대로 가는지 확인한다.
// 밀어 넣기와 예비 경로(/internal/battles/setup)는 같은 내용이라 여기서는 예비 경로로 확인한다.
// 저장소의 실제 content/ 폴더를 읽는다 (DB 불필요). 콘텐츠가 바뀌면 기대값도 같이 바꾼다.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { create, fromBinary, toBinary, toJson, type DescMessage, type MessageInitShape } from '@bufbuild/protobuf';

process.env.INTERNAL_API_KEY ??= 'test-internal-key';

const { config } = await import('../src/config/index.js');
const { loadContent, setContent } = await import('../src/content/store.js');
const { buildInternalServer, buildServer } = await import('../src/http/server.js');
const { asPlayer } = await import('./helpers/asPlayer.js');
const { JoinRoomRequestSchema, SetReadyRequestSchema, RoomSchema } = await import('../src/generated/n3/v1/room_pb.js');
const { BattleSetupRequestSchema, BattleSetupSchema, BattleStageRequestSchema, StageMapsSchema } = await import('../src/generated/n3/v1/internal_pb.js');
const { MapDefinitionSchema } = await import('../src/generated/n3/v1/map_pb.js');
const { battleMap, stageMaps } = await import('../src/matchmaking/map.js');

const app = buildServer();
app.log.level = 'silent';
const internalApp = buildInternalServer();
internalApp.log.level = 'silent';
const contentSet = await loadContent(config.contentDir);
before(async () => {
  setContent(contentSet);
  await app.ready();
  await internalApp.ready();
});
after(async () => {
  setContent(undefined);
  await app.close();
  await internalApp.close();
});

async function post<T extends DescMessage>(url: string, schema: T, body: MessageInitShape<T>, headers: Record<string, string> = {}) {
  const res = await internalApp.inject({
    method: 'POST',
    url,
    headers: { 'content-type': 'application/x-protobuf', ...headers },
    payload: Buffer.from(toBinary(schema, create(schema, body))),
  });
  assert.equal(res.statusCode, 200, `${url} -> ${res.statusCode}`);
  return res.rawPayload;
}

test('방 시작 시 콘텐츠 맵·시드·방 번호·참가자가 내부 API로 전투 서버에 전달되고, 맵 해시가 맞다', async () => {
  const maps = contentSet.list(MapDefinitionSchema);
  assert.ok(maps.length > 0, 'content/n3.v1.MapDefinition 에 맵이 없습니다');

  const host = `host-${randomUUID()}`;
  const guest = `guest-${randomUUID()}`;
  const room = fromBinary(RoomSchema, (await asPlayer(app, host, '/rooms/create')).rawPayload);
  await asPlayer(app, guest, '/rooms/join', JoinRoomRequestSchema, { roomId: room.roomId });
  await asPlayer(app, guest, '/rooms/ready', SetReadyRequestSchema, { ready: true });
  assert.equal((await asPlayer(app, host, '/rooms/start')).statusCode, 200);

  const setup = fromBinary(
    BattleSetupSchema,
    await post('/internal/battles/setup', BattleSetupRequestSchema, { roomId: room.roomId }, { 'x-internal-key': process.env.INTERNAL_API_KEY! }),
  );
  assert.equal(setup.roomId, room.roomId);
  assert.equal(setup.roomNo, room.roomNo);
  assert.deepEqual(setup.playerIds, [host, guest]);
  assert.ok(setup.seed > 0);
  assert.ok(setup.startedAtMs > 0n);
  // 받은 바이트로 다시 계산한 해시가 같아야 한다 (전투 서버가 하는 확인)
  assert.ok(createHash('sha256').update(setup.mapData).digest().equals(Buffer.from(setup.mapSha256)), 'map_sha256 이 map_data 와 맞지 않습니다');
  // 입장: 첫 스테이지의 맵 전부. map_data 는 그 첫 맵
  assert.equal(setup.stage?.stageId, 'stage_01');
  assert.deepEqual(setup.stage.maps[0].mapData, setup.mapData);

  // 씬 전환: next_stage_id 가 빌 때까지 다음 스테이지를 받는다
  const fetchStage = async (stageId: string) =>
    fromBinary(StageMapsSchema, await post('/internal/battles/stage', BattleStageRequestSchema, { roomId: room.roomId, stageId }, { 'x-internal-key': process.env.INTERNAL_API_KEY! }));
  const stages = [setup.stage];
  while (stages.at(-1)!.nextStageId) {
    const stage = await fetchStage(stages.at(-1)!.nextStageId);
    assert.equal(stage.stageId, stages.at(-1)!.nextStageId);
    stages.push(stage);
  }
  // 스테이지마다 자기 맵만 순서대로 오고, 합치면 콘텐츠 전체다 (파일 이름순 = 진행 순서)
  for (const stage of stages) assert.ok(stage.maps.every((m) => m.mapId === stage.stageId || m.mapId.startsWith(`${stage.stageId}_`)));
  const received = stages.flatMap((s) => s.maps);
  assert.deepEqual(received.map((m) => m.mapId), maps.map((e) => e.name));
  for (const [i, m] of received.entries()) {
    assert.ok(createHash('sha256').update(m.mapData).digest().equals(Buffer.from(m.mapSha256)));
    assert.equal(fromBinary(MapDefinitionSchema, m.mapData).mapId, m.mapId, '간단 형식도 최상위 map_id 가 채워져야 합니다');
    // 콘텐츠와 바이트로 비교한다 (float 필드는 직렬화 때 float32 로 반올림됨)
    const source = toBinary(MapDefinitionSchema, { ...maps[i].message, mapId: m.mapId });
    assert.ok(Buffer.from(source).equals(Buffer.from(m.mapData)), `${m.mapId}: 전달된 맵이 콘텐츠와 다릅니다`);
  }

  // 없는 스테이지 400, 없는 방 404, 내부 키 없음 401
  const status = async (body: { roomId: string; stageId: string }, key = process.env.INTERNAL_API_KEY!) =>
    (await internalApp.inject({
      method: 'POST', url: '/internal/battles/stage', headers: { 'content-type': 'application/x-protobuf', 'x-internal-key': key },
      payload: Buffer.from(toBinary(BattleStageRequestSchema, create(BattleStageRequestSchema, body))),
    })).statusCode;
  assert.equal(await status({ roomId: room.roomId, stageId: 'stage_99' }), 400);
  assert.equal(await status({ roomId: room.roomId, stageId: '' }), 400);
  assert.equal(await status({ roomId: 'none', stageId: 'stage_02' }), 404);
  assert.equal(await status({ roomId: room.roomId, stageId: 'stage_02' }, 'wrong'), 401);
});

test('기획 맵 JSON 의 값이 MapDefinition 으로 빠짐없이 읽힌다 (null·기본값 제외)', async () => {
  for (const entry of contentSet.list(MapDefinitionSchema)) {
    const raw = JSON.parse(await readFile(join(config.contentDir, 'n3.v1.MapDefinition', `${entry.name}.json`), 'utf8'));
    const back = toJson(MapDefinitionSchema, entry.message);
    const lost: string[] = [];
    const walk = (a: unknown, b: unknown, path: string): void => {
      if (a === null || a === false || a === 0 || a === '') return; // 미정·기본값은 생략된다
      if (Array.isArray(a)) return a.forEach((x, i) => walk(x, (b as unknown[] | undefined)?.[i], `${path}[${i}]`));
      if (typeof a === 'object') {
        for (const [k, v] of Object.entries(a)) walk(v, (b as Record<string, unknown> | undefined)?.[k], `${path}.${k}`);
        return;
      }
      const same = typeof a === 'number' ? typeof b === 'number' && Math.abs(a - b) < 1e-6 : a === b;
      if (!same) lost.push(`${path}: ${String(a)} -> ${String(b)}`);
    };
    walk(raw, back, entry.name);
    assert.deepEqual(lost, []);
  }
});

test('스테이지 묶음: 3스테이지와 stage_boss 를 추가해도 순서대로 이어진다', () => {
  const maps = ['stage_01_01', 'stage_01_02', 'stage_02_01', 'stage_03_01', 'stage_boss'].map((id) => battleMap(new TextEncoder().encode(id), id));
  const seen: string[][] = [];
  let next: string | undefined;
  do {
    const stage = stageMaps(maps, next)!;
    seen.push([stage.stageId, ...stage.maps.map((m) => m.mapId)]);
    next = stage.nextStageId;
  } while (next);
  assert.deepEqual(seen, [
    ['stage_01', 'stage_01_01', 'stage_01_02'],
    ['stage_02', 'stage_02_01'],
    ['stage_03', 'stage_03_01'],
    ['stage_boss', 'stage_boss'],
  ]);
  assert.equal(stageMaps(maps, 'stage_04'), undefined);
});
