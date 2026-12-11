// 로그 파일: 한국 날짜별 파일에 쓰고, 보관 기간(3일)이 지난 파일만 지운다.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { expiredLogFiles, startLogFiles } from '../src/log/files.js';
import { kstIso } from '../src/log/time.js';

const dir = mkdtempSync(join(tmpdir(), 'n3-logs-'));
after(() => rmSync(dir, { recursive: true, force: true }));

test('KST 시각은 UTC + 9시간', () => {
  assert.equal(kstIso(Date.UTC(2026, 11, 10, 15, 30)), '2026-12-11T00:30:00.000+09:00');
});

test('3일 보관: 오늘(12-11) 기준 12-08 이전 파일만 지울 대상', () => {
  const names = ['main-2026-12-07.log', 'main-2026-12-08.log', 'main-2026-12-09.log', 'main-2026-12-10.log', 'main-2026-12-11.log', 'other-2026-01-01.log', 'main-x.log'];
  // 2026-12-11 00:30 KST (UTC 로는 아직 12-10)
  assert.deepEqual(expiredLogFiles(names, 'main', 3, Date.UTC(2026, 11, 10, 15, 30)), ['main-2026-12-07.log', 'main-2026-12-08.log']);
});

test('시작 시 오래된 파일 삭제, 오늘 파일에 기록', () => {
  const old = join(dir, 'main-2000-01-01.log');
  writeFileSync(old, 'x');
  const files = startLogFiles(dir, 'main', 3);
  try {
    assert.equal(existsSync(old), false);
    files.write('hello');
    assert.match(readFileSync(join(dir, `main-${kstIso().slice(0, 10)}.log`), 'utf8'), /hello\n$/);
  } finally {
    files.stop();
  }
});
