// 플레이어·몬스터 정의(content/n3.v1.PlayerDef, n3.v1.MonsterDef)가 방 시작 → 전투 정보(BattleSetup)에 콘텐츠 그대로 들어가는지 확인한다.
// DB·네트워크 불필요. 맵 파일과 무관하게 돌도록 두 폴더만 임시 폴더로 복사해 읽는다. 맵 전달은 mapContent.test.ts.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, afterEach, test } from 'node:test';
import { fromBinary, toBinary, toJson, type DescMessage } from '@bufbuild/protobuf';

const { BattlePushError } = await import('../src/battle/setupPush.js');
const { config } = await import('../src/config/index.js');
const { loadContent, setContent } = await import('../src/content/store.js');
const { BattleSetupSchema } = await import('../src/generated/n3/v1/internal_pb.js');
const { MonsterDefSchema } = await import('../src/generated/n3/v1/monster_pb.js');
const { PlayerDefSchema } = await import('../src/generated/n3/v1/player_pb.js');
const rooms = await import('../src/matchmaking/rooms.js');

const dir = await mkdtemp(join(tmpdir(), 'n3-defs-'));
after(() => rm(dir, { recursive: true, force: true }));
for (const { typeName } of [PlayerDefSchema, MonsterDefSchema]) await cp(join(config.contentDir, typeName), join(dir, typeName), { recursive: true });
const contentSet = await loadContent(dir);

afterEach(() => {
  setContent(undefined);
  rooms.setBattleSetupPusher(undefined);
  rooms.resetForTests();
});

function readyRoom() {
  const host = `host-${randomUUID()}`;
  const guest = `guest-${randomUUID()}`;
  const room = rooms.createRoom(host);
  rooms.joinRoom(guest, room.roomId);
  rooms.setReady(guest, true);
  return { host, room };
}

test('방 시작 시 밀어 넣는 전투 정보에 플레이어·몬스터 정의가 각각 콘텐츠 그대로 들어 있다', async () => {
  setContent(contentSet);
  const pushed: Uint8Array[] = [];
  rooms.setBattleSetupPusher({ async push(setup) { pushed.push(toBinary(BattleSetupSchema, setup)); } });
  const { host, room } = readyRoom();
  await rooms.startRoom(host);

  const setup = fromBinary(BattleSetupSchema, pushed[0]);
  assert.ok(setup.playerInfo && setup.monsterInfo, 'player_info·monster_info 가 없습니다');
  // float 는 직렬화 때 float32 로 반올림되므로 바이트로 비교한다
  assert.deepEqual(toBinary(PlayerDefSchema, setup.playerInfo), toBinary(PlayerDefSchema, contentSet.list(PlayerDefSchema)[0].message));
  assert.deepEqual(toBinary(MonsterDefSchema, setup.monsterInfo), toBinary(MonsterDefSchema, contentSet.list(MonsterDefSchema)[0].message));
  // 예비 경로(/internal/battles/setup)도 같은 함수로 만든 같은 내용이다
  assert.deepEqual(toBinary(BattleSetupSchema, rooms.toBattleSetup(rooms.getStartedRoom(room.roomId))), pushed[0]);
});

test('전달에 실패해 WAITING 으로 돌아가면 정의도 비운다', async () => {
  setContent(contentSet);
  rooms.setBattleSetupPusher({ async push() { throw new BattlePushError('HTTP 400 test', false); } });
  const { host, room } = readyRoom();
  await assert.rejects(rooms.startRoom(host));
  assert.equal(room.playerInfo, undefined);
  assert.equal(room.monsterInfo, undefined);
});

test('정의 콘텐츠가 없으면 필드 없이 보낸다 (방 시작은 된다)', async () => {
  const { host, room } = readyRoom();
  await rooms.startRoom(host);
  const setup = fromBinary(BattleSetupSchema, toBinary(BattleSetupSchema, rooms.toBattleSetup(room)));
  assert.equal(setup.playerInfo, undefined);
  assert.equal(setup.monsterInfo, undefined);
});

for (const schema of [PlayerDefSchema, MonsterDefSchema] as DescMessage[]) {
  test(`기획 JSON 의 값이 ${schema.typeName} 으로 빠짐없이 읽힌다`, async () => {
    const entries = contentSet.list(schema);
    assert.equal(entries.length, 1);
    const raw = JSON.parse(await readFile(join(dir, schema.typeName, `${entries[0].name}.json`), 'utf8'));
    // alwaysEmitImplicit: 0·false 도 나오게 해 모든 키를 비교한다
    // 빈 목록은 그 종류에 없는 값(예: melee 의 projectileAnglesDegrees)이라 뺀다
    const text = JSON.stringify(toJson(schema, entries[0].message, { alwaysEmitImplicit: true }), (_k, v) => (Array.isArray(v) && v.length === 0 ? undefined : v));
    assert.deepEqual(JSON.parse(text), raw);
  });
}

test('몬스터마다 전투 동작 5가지가 있어야 하고, 애니메이션이 비면 경고만 한다', async () => {
  const file = join(dir, MonsterDefSchema.typeName, 'monster.json');
  const original = await readFile(file, 'utf8');
  const keys = ['idle', 'run', 'warningSigns', 'attack', 'death'];
  for (const m of JSON.parse(original).monsters) assert.deepEqual(Object.keys(m.actions), keys, m.id);
  assert.ok(contentSet.warnings.some((w) => w.includes('grabber') && w.includes('warningSigns')));
  assert.ok(!contentSet.warnings.some((w) => w.includes('charger')));
  try {
    const broken = JSON.parse(original);
    delete broken.monsters[0].actions.warningSigns;
    delete broken.monsters[1].actions;
    broken.monsters[2].actions.run.animations = [''];
    await writeFile(file, JSON.stringify(broken));
    await assert.rejects(loadContent(dir), (err: Error) => /melee 의 actions 에 warningSigns 가/.test(err.message) && /ranged 의 actions 에 idle, run/.test(err.message) && /laser 의 actions 에 빈/.test(err.message));
    broken.monsters[0].actions.warning = {}; // 정해지지 않은 키는 형식 오류
    await writeFile(file, JSON.stringify(broken));
    await assert.rejects(loadContent(dir), /warning/);
  } finally {
    await writeFile(file, original);
  }
});
