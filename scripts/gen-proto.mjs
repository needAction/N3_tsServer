// proto/ 의 .proto 파일로 TypeScript(이 서버)와 C#(Unity / Mirror 배포용) 코드를 생성한다.
import { execSync } from 'node:child_process';
import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const PROTO_DIR = 'proto';
const CSHARP_OUT = 'generated/csharp';

function findProtos(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return findProtos(p);
    return e.name.endsWith('.proto') ? [relative(PROTO_DIR, p).split(sep).join('/')] : [];
  });
}

const run = (cmd) => execSync(cmd, { stdio: 'inherit' });

// 1. 린트 + TypeScript 생성 (buf)
run('npx buf lint');
run('npx buf generate');

// 2. C# 생성 (protoc)
rmSync(CSHARP_OUT, { recursive: true, force: true });
mkdirSync(CSHARP_OUT, { recursive: true });
const files = findProtos(PROTO_DIR);
run(`npx protoc -I ${PROTO_DIR} --csharp_out=${CSHARP_OUT} --csharp_opt=base_namespace= ${files.join(' ')}`);

console.log(`[proto] generated ${files.length} file(s) -> src/generated (TS), ${CSHARP_OUT} (C#)`);
