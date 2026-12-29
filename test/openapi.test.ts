// /docs (Swagger UI) 와 생성된 OpenAPI 문서 확인. DB 불필요.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';

process.env.INTERNAL_API_KEY ??= 'test-internal-key';

const { buildInternalServer, buildServer } = await import('../src/http/server.js');
const { DOCUMENTED_ROUTES } = await import('../src/http/openapi.js');

type Op = {
  description?: string;
  requestBody?: { content: Record<string, { schema: { $ref: string } }> };
  responses: Record<string, { description: string; content?: Record<string, { schema: { $ref: string } }> }>;
  security?: Record<string, string[]>[];
};
type Doc = {
  paths: Record<string, Record<string, Op>>;
  components: { schemas: Record<string, { properties?: Record<string, unknown> }>; securitySchemes: Record<string, Record<string, string>> };
};

const app = buildServer({ docs: true });
app.log.level = 'silent';
// 플러그인은 ready() 때 로드되므로 여기서 건 훅이 모든 라우트 등록을 본다
const registered: string[] = [];
const internalApp = buildInternalServer();
internalApp.log.level = 'silent';
const collect = (r: { method: string | string[]; url: string }) => {
  for (const m of [r.method].flat()) if (m !== 'HEAD' && !r.url.startsWith('/docs')) registered.push(`${m} ${r.url}`);
};
app.addHook('onRoute', collect);
// 내부 서버의 /health 는 공개 서버와 같은 경로라 한 번만 센다
internalApp.addHook('onRoute', (r) => { if (r.url.startsWith('/internal')) collect(r); });
let doc: Doc;

before(async () => {
  await app.ready();
  await internalApp.ready();
  const res = await app.inject({ method: 'GET', url: '/docs/json' });
  assert.equal(res.statusCode, 200);
  doc = res.json();
});
after(() => Promise.all([app.close(), internalApp.close()]));

describe('Swagger UI / OpenAPI', () => {
  test('/docs 에서 Swagger UI 가 열린다', async () => {
    const res = await app.inject({ method: 'GET', url: '/docs' });
    const page = res.statusCode === 302 ? await app.inject({ method: 'GET', url: res.headers.location as string }) : res;
    assert.equal(page.statusCode, 200);
    assert.match(String(page.headers['content-type']), /text\/html/);
    assert.match(page.body, /swagger-ui/i);
  });

  test('/rooms/start: 본문 없음, Bearer 인증, protobuf 응답, 401/403/409 포함', () => {
    const op = doc.paths['/rooms/start'].post;
    assert.equal(op.requestBody, undefined);
    assert.deepEqual(op.security, [{ accessToken: [] }]);
    assert.equal(op.responses['200'].content!['application/x-protobuf'].schema.$ref, '#/components/schemas/n3.v1.Room');
    for (const code of ['401', '403', '404', '409']) {
      assert.equal(op.responses[code].content!['application/x-protobuf'].schema.$ref, '#/components/schemas/n3.v1.ErrorResponse');
    }
  });

  test('/rooms/join: 요청 예시에 아이디 없이 room_id 만, Bearer 헤더 포함', () => {
    const op = doc.paths['/rooms/join'].post;
    assert.equal(op.requestBody!.content['application/x-protobuf'].schema.$ref, '#/components/schemas/n3.v1.JoinRoomRequest');
    assert.match(op.description!, /12 07 52 4f 4f 4d 5f 49 44/); // JoinRoomRequest{room_id:"ROOM_ID"} 바이너리
    assert.match(op.description!, /authorization: Bearer <ACCESS_TOKEN>/);
  });

  test('Room 스키마가 .proto 필드(can_start 포함)를 그대로 보여 준다', () => {
    const fields = Object.keys(doc.components.schemas['n3.v1.Room'].properties!);
    assert.deepEqual(fields, ['room_id', 'host_id', 'members', 'state', 'can_start', 'room_no', 'title']);
  });

  test('204 응답은 본문이 없다', () => {
    for (const [path, method] of [['/rooms/leave', 'post'], ['/internal/battles/result', 'post'], ['/internal/battles/abort', 'post']]) {
      const res = doc.paths[path][method].responses;
      assert.ok(res['204'], path);
      assert.equal(res['204'].content, undefined, path);
      assert.equal(res['200'], undefined, path);
    }
  });

  test('내부 API 는 x-internal-key 헤더 인증으로 표시되고 키 값은 노출하지 않는다', () => {
    assert.deepEqual(doc.components.securitySchemes.internalKey, {
      type: 'apiKey',
      in: 'header',
      name: 'x-internal-key',
      description: doc.components.securitySchemes.internalKey.description,
    });
    for (const path of ['/internal/battles/setup', '/internal/battles/result', '/internal/battles/abort', '/internal/battles/presence']) {
      const op = doc.paths[path].post;
      assert.deepEqual(op.security, [{ internalKey: [] }]);
      assert.ok(op.responses['401']);
    }
    const raw = JSON.stringify(doc);
    assert.ok(!raw.includes('test-internal-key') && !raw.includes('dev-internal-key'));
  });

  test('전투 상태 보고 스키마와 오류·생존 정책이 문서에 포함된다', () => {
    const op = doc.paths['/internal/battles/presence'].post;
    assert.ok(op.requestBody);
    assert.ok(op.description);
    const body = op.requestBody.content['application/x-protobuf'].schema;
    assert.equal(body.$ref, '#/components/schemas/n3.v1.BattlePresence');
    for (const status of ['204', '400', '401', '404', '409']) assert.ok(op.responses[status]);
    assert.ok(op.description.includes('준비 중 10초, 전투 중 60초'));
    assert.ok(op.description.includes('RUNNING'));
  });

  test('BattleSetup 문서에 플레이어·몬스터 정의 스키마와 읽는 법이 나온다', () => {
    const op = doc.paths['/internal/battles/setup'].post;
    assert.ok(op.description!.includes('player_info') && op.description!.includes('monster_info'));
    const field = (type: string, name: string) => doc.components.schemas[type].properties![name] as { description: string; allOf?: { $ref: string }[] };
    assert.equal(field('n3.v1.BattleSetup', 'player_info').allOf![0].$ref, '#/components/schemas/n3.v1.PlayerDef');
    assert.equal(field('n3.v1.BattleSetup', 'monster_info').allOf![0].$ref, '#/components/schemas/n3.v1.MonsterDef');
    assert.match(field('n3.v1.MonsterAttack', 'kind').description, /sector, projectileFan, instantBeam/);
    // 몬스터 전투 동작: 다섯 필드마다 설명이 있고, 읽는 법과 응답 예시에도 나온다
    assert.equal(field('n3.v1.MonsterStats', 'actions').allOf![0].$ref, '#/components/schemas/n3.v1.MonsterActions');
    const actions = ['idle', 'run', 'warning_signs', 'attack', 'death'];
    assert.deepEqual(Object.keys(doc.components.schemas['n3.v1.MonsterActions'].properties!), actions);
    for (const name of actions) {
      assert.match(field('n3.v1.MonsterActions', name).description, /^field \d\. \S/, name);
      assert.ok(op.description!.includes(`      ${name} { animations: `), `응답 예시에 ${name}`);
    }
    assert.match(field('n3.v1.MonsterAction', 'animations').description, /Animator/);
    assert.match(field('n3.v1.PlayerWeapon', 'damage_per_bullet').description, /optional/);
    assert.doesNotMatch(field('n3.v1.PlayerWeapon', 'id').description, /optional/);
  });

  test('문서의 경로 목록 = 실제 라우트 (/docs 제외)', () => {
    const actual = [...registered].sort();
    assert.equal(actual.length, 19);
    const documented = DOCUMENTED_ROUTES.map((r) => `${r.method} ${r.path}`).sort();
    assert.deepEqual(documented, actual);
    for (const r of DOCUMENTED_ROUTES) assert.ok(doc.paths[r.path][r.method.toLowerCase()], `${r.method} ${r.path}`);
  });
});

test('docs/openapi.json 이 최신이다 (다르면 npm run docs:openapi 후 커밋)', async () => {
  const { readFileSync } = await import('node:fs');
  const { OPENAPI_FILE, renderOpenApi } = await import('../scripts/export-openapi.js');
  // Windows Git 체크아웃은 CRLF 일 수 있으므로 줄바꿈은 무시하고 비교
  const saved = readFileSync(OPENAPI_FILE, 'utf8').replaceAll('\r\n', '\n');
  assert.equal(saved, renderOpenApi(), 'docs/openapi.json 이 오래됨: npm run docs:openapi');
});

test('docs: false 이면 /docs, /docs/json 이 없다', async () => {
  const prod = buildServer({ docs: false });
  prod.log.level = 'silent';
  await prod.ready();
  assert.equal((await prod.inject({ method: 'GET', url: '/docs' })).statusCode, 404);
  assert.equal((await prod.inject({ method: 'GET', url: '/docs/json' })).statusCode, 404);
  await prod.close();
});
