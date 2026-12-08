// API 명세(OpenAPI)를 docs/openapi.json 으로 내보낸다. 서버를 띄우지 않고 공유할 때 쓴다.
// 받은 사람은 https://editor.swagger.io 에서 File > Import file 로 열면 /docs 와 같은 화면을 볼 수 있다.
// 사용: npm run docs:openapi  (API 나 .proto 를 바꾸면 다시 실행해서 커밋. 오래된 파일이면 npm test 가 실패한다)
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildOpenApiDocument } from '../src/http/openapi.js';

export const OPENAPI_FILE = fileURLToPath(new URL('../docs/openapi.json', import.meta.url));

export function renderOpenApi(): string {
  return JSON.stringify(buildOpenApiDocument(), null, 2) + '\n';
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  writeFileSync(OPENAPI_FILE, renderOpenApi());
  console.log(`[docs:openapi] ${OPENAPI_FILE}`);
}
