import type { MessageInitShape } from '@bufbuild/protobuf';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  AcceptInviteRequestSchema,
  CreateRoomRequestSchema,
  InviteListSchema,
  InviteRequestSchema,
  InviteSchema,
  JoinRoomRequestSchema,
  RoomListSchema,
  RoomSchema,
  RoomState,
  SetReadyRequestSchema,
} from '../../generated/n3/v1/room_pb.js';
import { BattleTicketSchema } from '../../generated/n3/v1/ticket_pb.js';
import { issueBattleTicket, parseSigningKey, type SigningKey } from '../../battle/tickets.js';
import { config } from '../../config/index.js';
import * as rooms from '../../matchmaking/rooms.js';
import { requireAuth } from '../auth-guard.js';
import { protoRoute } from '../protobuf.js';

const toRoom = (r: rooms.Room): MessageInitShape<typeof RoomSchema> => ({
  roomId: r.roomId,
  hostId: r.hostId,
  members: r.playerIds.map((playerId) => ({ playerId, ready: rooms.isReady(r, playerId) })),
  state: r.state === 'started' ? RoomState.STARTED : RoomState.WAITING,
  canStart: rooms.canStart(r),
  roomNo: r.roomNo,
  title: r.title,
});

const toInvite = (i: rooms.Invite): MessageInitShape<typeof InviteSchema> => ({
  inviteId: i.inviteId,
  fromId: i.fromId,
  toId: i.toId,
});

let signingKey: SigningKey | undefined;
const ticketKey = () => (signingKey ??= parseSigningKey(config.battleTicketSigningKey));

/** 토큰으로 확인한 요청자. 접속 시각도 갱신한다 */
function player(req: FastifyRequest, roomHeartbeat = true): string {
  rooms.touch(req.playerId, Date.now(), roomHeartbeat);
  return req.playerId;
}

/** 방·초대 API. 모두 액세스 토큰이 필요하고, 요청자는 토큰으로만 정한다 (본문의 아이디를 믿지 않음) */
export async function roomRoutes(app: FastifyInstance): Promise<void> {
  requireAuth(app);

  // 클라이언트 요청이 없어도 만료 정리를 실행합니다. 서버 종료 시 타이머도 해제합니다.
  const expiryTimer = setInterval(() => rooms.expirePresence(), 250);
  expiryTimer.unref();
  app.addHook('onClose', async () => { clearInterval(expiryTimer); });

  protoRoute(app, { method: 'get', path: '/rooms', response: RoomListSchema }, (_, req) => {
    player(req, false);
    return { rooms: rooms.listRooms().map(toRoom) };
  });

  // 본문(CreateRoomRequest)은 없어도 된다: 제목 없는 방
  protoRoute(app, { path: '/rooms/create', request: CreateRoomRequestSchema, requestOptional: true, response: RoomSchema }, ({ title }, req) =>
    toRoom(rooms.createRoom(player(req), title)),
  );

  protoRoute(app, { path: '/rooms/join', request: JoinRoomRequestSchema, response: RoomSchema }, ({ roomId }, req) =>
    toRoom(rooms.joinRoom(player(req), roomId)),
  );

  protoRoute(app, { path: '/rooms/ready', request: SetReadyRequestSchema, response: RoomSchema }, ({ ready }, req) =>
    toRoom(rooms.setReady(player(req), ready)),
  );

  protoRoute(app, { path: '/rooms/start', response: RoomSchema }, async (_, req) => {
    // 전투 서버가 전투 정보를 확인해야 시작된다. 전달 실패 시 503 (방은 대기 상태)
    const room = await rooms.startRoom(player(req));
    // 저장에 실패하면 500. 방은 메모리에서 시작된 상태이므로 방장이 다시 요청하면 같은 방으로 다시 저장한다
    await rooms.persistStartedRoom(room);
    return toRoom(room);
  });

  protoRoute(app, { path: '/rooms/mine', response: RoomSchema }, (_, req) => toRoom(rooms.getMyRoom(player(req))));

  protoRoute(app, { path: '/rooms/leave' }, (_, req) => {
    rooms.leaveRoom(player(req));
  });

  // 전투 서버 입장권. 접속(재접속 포함)할 때마다 새로 받는다
  protoRoute(app, { path: '/rooms/battle-ticket', response: BattleTicketSchema }, (_, req) => {
    const playerId = player(req);
    const room = rooms.getMyRoom(playerId);
    if (room.state !== 'started') throw new rooms.MatchError(409, 'room is not started');
    return issueBattleTicket(ticketKey(), room.roomId, playerId);
  });

  protoRoute(app, { path: '/invites', request: InviteRequestSchema, response: InviteSchema }, ({ targetId }, req) =>
    toInvite(rooms.sendInvite(player(req, false), targetId)),
  );

  protoRoute(app, { path: '/invites/list', response: InviteListSchema }, (_, req) => ({
    invites: rooms.listInvites(player(req, false)).map(toInvite),
  }));

  protoRoute(app, { path: '/invites/accept', request: AcceptInviteRequestSchema, response: RoomSchema }, async ({ inviteId }, req) => {
    const room = await rooms.acceptInvite(player(req), inviteId);
    await rooms.persistStartedRoom(room);
    return toRoom(room);
  });
}
