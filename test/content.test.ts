// 기획 콘텐츠(content/*.json) 읽기·검사 테스트. DB 불필요.
// 예시 메시지로 n3.v1.NetworkProfile(build.proto)을 쓴다. 기획 메시지가 생기면 그 메시지로 바꿔도 된다.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';

const { config } = await import('../src/config/index.js');
const { ContentError, loadContent } = await import('../src/content/store.js');
const { NetworkProfileSchema } = await import('../src/generated/n3/v1/build_pb.js');

const dirs: string[] = [];
after(() => Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true }))));

/** { '폴더/파일': 내용 } 으로 임시 콘텐츠 폴더를 만든다 */
async function fixture(files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'n3-content-'));
  dirs.push(dir);
  for (const [path, body] of Object.entries(files)) {
    await mkdir(join(dir, path, '..'), { recursive: true });
    await writeFile(join(dir, path), body);
  }
  return dir;
}

async function problemsOf(dir: string): Promise<string[]> {
  try {
    await loadContent(dir);
  } catch (err) {
    assert.ok(err instanceof ContentError, String(err));
    return err.problems;
  }
  assert.fail('ContentError 가 나야 함');
}

const LOCAL = JSON.stringify({ mainServerUrl: 'http://localhost:3000', battleServerHost: '127.0.0.1', battleServerPort: 7777 });

describe('loadContent', () => {
  test('저장소 content/ 폴더는 항상 검사를 통과한다', async () => {
    await loadContent(config.contentDir);
  });

  test('메시지 이름 폴더의 JSON 을 그 메시지로 읽는다', async () => {
    const dir = await fixture({ 'n3.v1.NetworkProfile/local.json': LOCAL, 'README.md': '설명 파일은 무시' });
    const set = await loadContent(dir);
    assert.equal(set.size, 1);
    assert.equal(set.get(NetworkProfileSchema, 'local')?.battleServerPort, 7777);
    assert.equal(set.get(NetworkProfileSchema, 'missing'), undefined);
    assert.deepEqual(
      set.list(NetworkProfileSchema).map((e) => e.name),
      ['local'],
    );
    assert.deepEqual(set.summary(), { 'n3.v1.NetworkProfile': 1 });
  });

  test('빈 폴더는 정상 (0개)', async () => {
    assert.equal((await loadContent(await fixture({}))).size, 0);
  });

  test('폴더가 없으면 오류', async () => {
    const problems = await problemsOf(join(tmpdir(), 'n3-content-does-not-exist'));
    assert.match(problems[0], /콘텐츠 폴더가 없습니다/);
  });

  test('문제를 한 번에 모두 알려 준다 (파일 이름 포함)', async () => {
    const dir = await fixture({
      'n3.v1.NetworkProfile/ok.json': LOCAL,
      'n3.v1.NetworkProfile/unknown_field.json': JSON.stringify({ mainServerUrl: 'x', typoField: 1 }),
      'n3.v1.NetworkProfile/wrong_type.json': JSON.stringify({ battleServerPort: 'seven' }),
      'n3.v1.NetworkProfile/broken.json': '{ "mainServerUrl": ',
      'n3.v1.NetworkProfile/note.txt': 'json 아님',
      'n3.v1.NoSuchMessage/a.json': '{}',
    });
    const problems = await problemsOf(dir);
    assert.equal(problems.length, 5, problems.join('\n'));
    for (const name of ['unknown_field.json', 'wrong_type.json', 'broken.json', 'note.txt', 'n3.v1.NoSuchMessage/']) {
      assert.ok(problems.some((p) => p.includes(name)), `${name} 누락:\n${problems.join('\n')}`);
    }
    assert.ok(!problems.some((p) => p.includes('ok.json')));
  });
});

// 맵 내용 검사 (src/content/mapCheck.ts). 저장소의 실제 1-1 맵을 복사해 한 군데씩 바꿔 본다.
describe('맵 콘텐츠 내용 검사', () => {
  const MAP_DIR = 'n3.v1.MapDefinition';
  type Json = Record<string, any>; // 실제 맵 JSON 을 고쳐 보기 위한 느슨한 타입

  async function realMap(): Promise<Json> {
    const files = (await readdir(join(config.contentDir, MAP_DIR))).filter((f) => f.endsWith('.json')).sort();
    return JSON.parse(await readFile(join(config.contentDir, MAP_DIR, files[0]), 'utf8')) as Json;
  }

  /** 실제 맵을 고쳐서 검사한다 */
  async function withMap(edit: (map: Json) => void, extra: Record<string, string> = {}) {
    const map = await realMap();
    edit(map);
    return fixture({ [`${MAP_DIR}/stage_01_01.json`]: JSON.stringify(map), ...extra });
  }

  test('지금 1-1 맵: 오류 없음, 정해지지 않은 배치 값은 경고로만 알린다', async () => {
    const set = await loadContent(config.contentDir);
    const text = set.warnings.join('\n');
    for (const word of ['worldUnitToMeters', 'sceneFile', '시작 위치 A 의 anchorId', '시작 위치 B 의 position', 'walkableArea', 'blockedAndCollisionAreas', 'worldPositions', '임시 이름']) {
      assert.ok(text.includes(word), `${word} 경고 누락:\n${text}`);
    }
  });

  test('값을 채우면 그 경고가 사라진다', async () => {
    const dir = await withMap((m) => {
      const meta = m.guideReview.mapMetadata;
      meta.sceneFile = { value: 'Assets/1.Scene/Stage1_Casting_Cathedral.unity', status: 'confirmed' };
      meta.worldUnitToMeters = 1;
      meta.playerStartLocations = [
        { role: 'A', anchorId: 'Start_A', position: [0, 0, 0], status: 'confirmed' },
        { role: 'B', anchorId: 'Start_B', position: [2, 0, 0], status: 'confirmed' },
      ];
      meta.walkableArea = { value: { polygons: [] }, status: 'confirmed' };
      meta.blockedAndCollisionAreas = { value: { polygons: [] }, status: 'confirmed' };
      m.spawnPolicy.anchorSelection.worldPositions = {};
      m.objectivePressure.anchorIdsStatus = 'confirmed';
    });
    assert.deepEqual((await loadContent(dir)).warnings, []);
  });

  test('전투가 틀어지는 값은 오류로 모두 알려 준다', async () => {
    const dir = await withMap((m) => {
      m.guideReview.mapMetadata.mapId.value = 'other_map';
      m.guideReview.mapMetadata.playerCount = { min: 3, max: 4, status: 'x' };
      m.guideReview.mapMetadata.worldUnitToMeters = 0;
      m.startPolicy.requiredPlayers = 3;
      m.spawnPolicy.waves[1].waveNumber = 5;
      m.spawnPolicy.waves[2].totalCount = 0;
      m.validation.normalPlannedSpawnCount = 999;
      m.guideReview.mapMetadata.playerStartLocations = [
        { role: 'A', anchorId: 'S', status: '' },
        { role: 'A', anchorId: 'S', status: '' },
      ];
      m.objectivePressure.spawnAnchorIds = ['P1', 'P1', ''];
    });
    const problems = await problemsOf(dir);
    for (const word of [
      'guideReview.mapMetadata.mapId',
      'playerCount',
      'worldUnitToMeters',
      'startPolicy.requiredPlayers',
      'waves[1].waveNumber',
      'waves[2].totalCount',
      'normalWaveTotals',
      'normalPlannedSpawnCount',
      '역할 A',
      '앵커 S',
      '빈 값',
      'P1 가 두 번',
      'spawnPointCount',
    ]) {
      assert.ok(problems.some((p) => p.includes(word)), `${word} 오류 누락:\n${problems.join('\n')}`);
    }
    assert.ok(problems.every((p) => p.includes('stage_01_01.json')), '오류에 파일 이름이 있어야 함');
  });

  const simple = (mapId: string, edit: (map: Json) => void = () => {}) => {
    const map: Json = { mapId, waveCount: 1, waves: [{ waveNumber: 1, monsters: [{ monsterType: 'melee', spawnCount: 1, anchorName: 'A' }] }] };
    edit(map);
    return JSON.stringify({ map });
  };
  const files = (...ids: string[]) => Object.fromEntries(ids.map((id) => [`${MAP_DIR}/${id}.json`, simple(id)]));

  test('번호가 이어지고 stage_boss 로 끝나면 통과', async () => {
    assert.equal((await loadContent(await fixture(files('stage_01_01', 'stage_01_02', 'stage_02_01', 'stage_boss')))).size, 4);
  });

  test('스테이지·방 번호가 빠지면 빠진 맵을 알려 준다', async () => {
    const problems = await problemsOf(await fixture(files('stage_01_01', 'stage_01_03', 'stage_03_01')));
    assert.equal(problems.length, 2, problems.join('\n'));
    assert.match(problems[0], /stage_01_03 앞에 stage_01_02/);
    assert.match(problems[1], /stage_03_01 앞에 stage_02_01/);
  });

  test('이름 규칙이 다르거나 파일 이름과 mapId 가 다르면 오류', async () => {
    const problems = await problemsOf(await fixture({ ...files('stage_01_01', 'stage_1_2'), [`${MAP_DIR}/stage_01_02.json`]: simple('stage_01_03') }));
    assert.ok(problems.some((p) => p.includes('stage_1_2') && p.includes('규칙')), problems.join('\n'));
    assert.ok(problems.some((p) => p.includes('stage_01_02.json') && p.includes('파일 이름')), problems.join('\n'));
  });

  test('간단 형식: 웨이브 값과 몬스터 종류를 확인한다', async () => {
    const problems = await problemsOf(
      await fixture({
        [`${MAP_DIR}/stage_01_01.json`]: simple('stage_01_01', (m) => {
          m.waveCount = 3;
          m.waves[0].monsters.push({ monsterType: 'unknown', spawnCount: 0, anchorName: '' });
          m.waves.push({ waveNumber: 5, monsters: [] });
        }),
        'n3.v1.MonsterDef/monster.json': JSON.stringify({ monsters: [{ id: 'melee' }] }),
      }),
    );
    for (const word of ['waveCount 3', 'spawnCount', 'anchorName', 'monsterType(unknown)', 'waves[1].waveNumber', 'waves[1].monsters'])
      assert.ok(problems.some((p) => p.includes(word)), `${word} 오류 누락:\n${problems.join('\n')}`);
  });

  test('mapId 가 비었거나 여러 파일에 같으면 오류', async () => {
    const map = await realMap();
    const empty = { ...map, mapId: '' };
    const problems = await problemsOf(
      await fixture({ [`${MAP_DIR}/a.json`]: JSON.stringify(map), [`${MAP_DIR}/b.json`]: JSON.stringify(map), [`${MAP_DIR}/c.json`]: JSON.stringify(empty) }),
    );
    assert.ok(problems.some((p) => p.includes('c.json') && p.includes('mapId 가 비어')), problems.join('\n'));
    assert.ok(problems.some((p) => p.includes('여러 파일') && p.includes('a.json') && p.includes('b.json')), problems.join('\n'));
  });
});

// 플레이어·몬스터 정의 내용 검사 (src/content/battleDefs.ts)
describe('플레이어·몬스터 정의 내용 검사', () => {
  test('파일이 여러 개이거나 id 가 비었거나 겹치면 오류', async () => {
    const problems = await problemsOf(
      await fixture({
        'n3.v1.PlayerDef/a.json': JSON.stringify({ weapons: [{ id: 'rifle' }, { id: 'rifle' }] }),
        'n3.v1.PlayerDef/b.json': JSON.stringify({ weapons: [{ id: 'rifle' }] }),
        'n3.v1.MonsterDef/m.json': JSON.stringify({ monsters: [{ id: '', actions: { idle: {}, run: {}, warningSigns: {}, attack: {}, death: {} } }] }),
      }),
    );
    assert.equal(problems.length, 3, problems.join('\n'));
    assert.ok(problems.some((p) => p.includes('n3.v1.PlayerDef/') && p.includes('하나만')));
    assert.ok(problems.some((p) => p.includes('a.json') && p.includes('rifle')));
    assert.ok(problems.some((p) => p.includes('m.json') && p.includes('빈 항목')));
  });
});
