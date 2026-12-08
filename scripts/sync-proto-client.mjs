// generated/csharp 의 C# 생성 코드를 같은 상위 폴더의 Unity 프로젝트(../GRAFTWAKE)로 복사한다.
// 먼저 `npm run proto` 로 생성한 뒤 실행한다. GRAFTWAKE 쪽 파일은 손으로 고치지 않는다.
// 기존 .cs 의 .meta 는 그대로 두어 Unity GUID가 바뀌지 않게 하고, 더 이상 생성되지 않는 .cs 는 .meta 와 함께 지운다.
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';

const SOURCE = 'generated/csharp/N3/Protocol/V1';
const CLIENT = resolve('..', 'GRAFTWAKE');
const TARGET = join(CLIENT, 'Assets/3.Script/Protocol/Generated');

if (!existsSync(join(CLIENT, 'Assets'))) {
  console.error(`[proto:client] Unity 프로젝트가 없습니다: ${CLIENT}\n  N3_Server와 GRAFTWAKE는 같은 상위 폴더 아래에 있어야 합니다 (docs/SETUP.md 0장).`);
  process.exit(1);
}
if (!existsSync(SOURCE)) {
  console.error(`[proto:client] C# 생성 코드가 없습니다: ${SOURCE}\n  먼저 npm run proto 를 실행하세요.`);
  process.exit(1);
}

const generated = readdirSync(SOURCE).filter((f) => f.endsWith('.cs'));
mkdirSync(TARGET, { recursive: true });

let changed = 0;
for (const file of generated) {
  const from = join(SOURCE, file);
  const to = join(TARGET, file);
  // 줄바꿈(LF/CRLF)만 다른 파일은 같은 파일로 본다 (Windows Git 체크아웃은 CRLF)
  if (existsSync(to) && sameText(from, to)) continue;
  copyFileSync(from, to);
  changed++;
}

const removed = readdirSync(TARGET).filter((f) => f.endsWith('.cs') && !generated.includes(f));
for (const file of removed) {
  rmSync(join(TARGET, file));
  rmSync(join(TARGET, `${file}.meta`), { force: true });
}

console.log(`[proto:client] ${generated.length}개 중 ${changed}개 갱신, ${removed.length}개 삭제 -> ${TARGET}`);

function sameText(a, b) {
  const normalize = (file) => readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
  return normalize(a) === normalize(b);
}
