// 개발용: 두 플레이어로 시작된 방(ROOM_STATE_STARTED)을 바로 만들고 room_id 를 출력한다.
// 로비 UI 없이 전투 서버 접속을 테스트할 때 쓴다 (초대 -> 수락 흐름, 수락하면 바로 시작).
// 사용: npm run dev:room -- [메인 서버 주소] [플레이어A] [플레이어B]
//   예) npm run dev:room
//       npm run dev:room -- http://192.168.1.34:3000 p1 p2
import { create, fromBinary, toBinary, type DescMessage, type MessageInitShape, type MessageShape } from '@bufbuild/protobuf';
import {
  AcceptInviteRequestSchema,
  InviteListSchema,
  InviteRequestSchema,
  InviteSchema,
  PlayerRequestSchema,
  RoomSchema,
} from '../src/generated/n3/v1/room_pb.js';

const [url = 'http://localhost:3000', playerA = 'p1', playerB = 'p2'] = process.argv.slice(2);

async function post<Req extends DescMessage, Res extends DescMessage>(
  path: string,
  reqSchema: Req,
  body: MessageInitShape<Req>,
  resSchema: Res,
): Promise<MessageShape<Res>> {
  const res = await fetch(url + path, {
    method: 'POST',
    headers: { 'content-type': 'application/x-protobuf' },
    body: toBinary(reqSchema, create(reqSchema, body)),
  });
  if (!res.ok) throw new Error(`${path} 실패: ${res.status} ${await res.text()}`);
  return fromBinary(resSchema, new Uint8Array(await res.arrayBuffer()));
}

// 이전 실행에서 대기 중인 방에 남아 있으면 초대 수락이 실패하므로 먼저 나간다. 초대는 접속 중(최근 요청)인 사람만 보낼 수 있다.
for (const playerId of [playerA, playerB]) {
  await fetch(url + '/rooms/leave', {
    method: 'POST',
    headers: { 'content-type': 'application/x-protobuf' },
    body: toBinary(PlayerRequestSchema, create(PlayerRequestSchema, { playerId })),
  });
  await post('/invites/list', PlayerRequestSchema, { playerId }, InviteListSchema);
}

const invite = await post('/invites', InviteRequestSchema, { playerId: playerA, targetId: playerB }, InviteSchema);
const room = await post('/invites/accept', AcceptInviteRequestSchema, { playerId: playerB, inviteId: invite.inviteId }, RoomSchema);

console.log(`시작된 방을 만들었습니다 (메인 서버 ${url})`);
console.log(`  room_id : ${room.roomId}`);
console.log(`  players : ${playerA}, ${playerB}`);
console.log('Unity 전투 접속 테스트 창에 room_id 와 플레이어 ID 를 넣어 접속하세요. 방은 시작 후 1시간 동안 유지됩니다.');
