// 기획 콘텐츠(content/*.json) 읽기·검사 테스트. DB 불필요.
// 예시 메시지로 n3.v1.NetworkProfile(build.proto)을 쓴다. 기획 메시지가 생기면 그 메시지로 바꿔도 된다.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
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
