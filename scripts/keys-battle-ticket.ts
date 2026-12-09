// 전투 입장권 서명 키(Ed25519)를 만들어 .env 에 넣는다.
//   BATTLE_TICKET_SIGNING_KEY  메인 서버용 비밀키
//   BATTLE_TICKET_PUBLIC_KEYS  전투 서버용 공개키
// 사용: npm run keys:battle-ticket [-- <key_id>]   (기본 key_id: 오늘 날짜 kYYYYMMDD)
// .env 에 이미 BATTLE_TICKET_SIGNING_KEY 가 있으면 바꾸지 않는다. 비밀키는 화면에 출력하지 않는다.
// 운영 서버 키는 이 스크립트로 만든 뒤 각 서버의 비밀 저장소(.env.production 등)에 직접 넣는다.
import { generateKeyPairSync } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { parseSigningKey, publicKeyOf } from '../src/battle/tickets.js';

const ENV_FILE = '.env';
const keyId = process.argv[2] ?? `k${new Date().toISOString().slice(0, 10).replaceAll('-', '')}`;

const current = existsSync(ENV_FILE) ? readFileSync(ENV_FILE, 'utf8') : '';
if (/^BATTLE_TICKET_SIGNING_KEY=/m.test(current)) {
  console.log(`${ENV_FILE} 에 BATTLE_TICKET_SIGNING_KEY 가 이미 있습니다. 바꾸려면 그 줄과 BATTLE_TICKET_PUBLIC_KEYS 줄을 지우고 다시 실행하세요.`);
  process.exit(0);
}

const { privateKey } = generateKeyPairSync('ed25519');
const seed = Buffer.from(privateKey.export({ format: 'jwk' }).d!, 'base64url').toString('base64');
const signing = `${keyId}:${seed}`;
const publicKeys = `${keyId}:${publicKeyOf(parseSigningKey(signing))}`;

const prefix = current.length > 0 && !current.endsWith('\n') ? '\n' : '';
appendFileSync(
  ENV_FILE,
  `${prefix}# 전투 입장권 서명 키 (npm run keys:battle-ticket). 비밀키는 메인 서버에만, 공개키는 전투 서버에 준다\nBATTLE_TICKET_SIGNING_KEY=${signing}\nBATTLE_TICKET_PUBLIC_KEYS=${publicKeys}\n`,
);
console.log(`${ENV_FILE} 에 입장권 키를 추가했습니다. key_id=${keyId}`);
console.log(`전투 서버용 공개키 (비밀 아님): BATTLE_TICKET_PUBLIC_KEYS=${publicKeys}`);
