// 개발용: 두 플레이어로 시작된 방(ROOM_STATE_STARTED)을 바로 만들고 room_id 를 출력한다.
// 로비 UI 없이 전투 서버 접속을 테스트할 때 쓴다 (초대 -> 수락 흐름, 수락하면 바로 시작).
// 두 아이디는 없으면 가입하고, 로그인해 받은 액세스 토큰으로 방 API 를 부른다.
// 사용: npm run dev:room -- [메인 서버 주소] [플레이어A] [플레이어B]
//   예) npm run dev:room
//       npm run dev:room -- http://192.168.1.34:3000 dev_p1 dev_p2
// 비밀번호는 환경 변수 DEV_ROOM_PASSWORD (기본값: 개발용 고정값). 개발 서버에서만 쓴다.
import { create, fromBinary, toBinary, type DescMessage, type MessageInitShape, type MessageShape } from '@bufbuild/protobuf';
import { LoginError, LoginRequestSchema, LoginResponseSchema, RegisterRequestSchema, RegisterResponseSchema } from '../src/generated/n3/v1/auth_pb.js';
import { AcceptInviteRequestSchema, InviteListSchema, InviteRequestSchema, InviteSchema, RoomSchema } from '../src/generated/n3/v1/room_pb.js';

const [url = 'http://localhost:3000', playerA = 'dev_p1', playerB = 'dev_p2'] = process.argv.slice(2);
const password = process.env.DEV_ROOM_PASSWORD ?? 'dev-password-1';

async function post<Res extends DescMessage>(
  path: string,
  token: string | undefined,
  resSchema: Res | undefined,
  req?: { schema: DescMessage; body: MessageInitShape<DescMessage> },
): Promise<MessageShape<Res>> {
  const res = await fetch(url + path, {
    method: 'POST',
    headers: {
      ...(req && { 'content-type': 'application/x-protobuf' }),
      ...(token && { authorization: `Bearer ${token}` }),
    },
    body: req && toBinary(req.schema, create(req.schema, req.body)),
  });
  if (!res.ok) throw new Error(`${path} 실패: ${res.status}`);
  return (resSchema ? fromBinary(resSchema, new Uint8Array(await res.arrayBuffer())) : undefined) as MessageShape<Res>;
}

async function login(id: string): Promise<string> {
  await post('/auth/register', undefined, RegisterResponseSchema, { schema: RegisterRequestSchema, body: { id, password } });
  const res = await post('/auth/login', undefined, LoginResponseSchema, { schema: LoginRequestSchema, body: { id, password } });
  if (res.error !== LoginError.UNSPECIFIED) throw new Error(`${id} 로그인 실패 (error ${res.error}). DEV_ROOM_PASSWORD 를 확인하세요`);
  return res.accessToken;
}

const tokenA = await login(playerA);
const tokenB = await login(playerB);

// 이전 실행에서 대기 중인 방에 남아 있으면 초대 수락이 실패하므로 먼저 나간다. 초대는 접속 중(최근 요청)인 사람만 보낼 수 있다.
for (const token of [tokenA, tokenB]) {
  await post('/rooms/leave', token, undefined);
  await post('/invites/list', token, InviteListSchema);
}

const invite = await post('/invites', tokenA, InviteSchema, { schema: InviteRequestSchema, body: { targetId: playerB } });
const room = await post('/invites/accept', tokenB, RoomSchema, { schema: AcceptInviteRequestSchema, body: { inviteId: invite.inviteId } });

console.log(`시작된 방을 만들었습니다 (메인 서버 ${url})`);
console.log(`  room_id : ${room.roomId}`);
console.log(`  players : ${playerA}, ${playerB}`);
console.log('전투 서버의 생존 신호로 방을 유지합니다. 첫 신호 이후 준비 중 10초, 전투 중 60초 단절 시 정리하며, 최장 유지 시간은 1시간입니다.');
