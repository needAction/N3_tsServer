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
import { decodeBody, sendProto } from '../protobuf.js';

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
function player(req: FastifyRequest): string {
  rooms.touch(req.playerId);
  return req.playerId;
}

/** 방·초대 API. 모두 액세스 토큰이 필요하고, 요청자는 토큰으로만 정한다 (본문의 아이디를 믿지 않음) */
export async function roomRoutes(app: FastifyInstance): Promise<void> {
  requireAuth(app);

  app.get('/rooms', async (req, reply) => {
    player(req);
    return sendProto(reply, RoomListSchema, { rooms: rooms.listRooms().map(toRoom) });
  });

  // 본문(CreateRoomRequest)은 없어도 된다: 제목 없는 방
  app.post('/rooms/create', async (req, reply) => {
    const { title } = req.body === undefined ? { title: '' } : decodeBody(CreateRoomRequestSchema, req.body);
    return sendProto(reply, RoomSchema, toRoom(rooms.createRoom(player(req), title)));
  });

  app.post('/rooms/join', async (req, reply) => {
    const { roomId } = decodeBody(JoinRoomRequestSchema, req.body);
    return sendProto(reply, RoomSchema, toRoom(rooms.joinRoom(player(req), roomId)));
  });

  app.post('/rooms/ready', async (req, reply) => {
    const { ready } = decodeBody(SetReadyRequestSchema, req.body);
    return sendProto(reply, RoomSchema, toRoom(rooms.setReady(player(req), ready)));
  });

  app.post('/rooms/start', async (req, reply) => {
    const room = rooms.startRoom(player(req));
    // 저장에 실패하면 500. 방은 메모리에서 시작된 상태이므로 방장이 다시 요청하면 같은 방으로 다시 저장한다
    await rooms.persistStartedRoom(room);
    return sendProto(reply, RoomSchema, toRoom(room));
  });

  app.post('/rooms/mine', async (req, reply) => {
    return sendProto(reply, RoomSchema, toRoom(rooms.getMyRoom(player(req))));
  });

  app.post('/rooms/leave', async (req, reply) => {
    rooms.leaveRoom(player(req));
    return reply.code(204).send();
  });

  // 전투 서버 입장권. 접속(재접속 포함)할 때마다 새로 받는다
  app.post('/rooms/battle-ticket', async (req, reply) => {
    const playerId = player(req);
    const room = rooms.getMyRoom(playerId);
    if (room.state !== 'started') throw new rooms.MatchError(409, 'room is not started');
    return sendProto(reply, BattleTicketSchema, issueBattleTicket(ticketKey(), room.roomId, playerId));
  });

  app.post('/invites', async (req, reply) => {
    const { targetId } = decodeBody(InviteRequestSchema, req.body);
    return sendProto(reply, InviteSchema, toInvite(rooms.sendInvite(player(req), targetId)));
  });

  app.post('/invites/list', async (req, reply) => {
    return sendProto(reply, InviteListSchema, { invites: rooms.listInvites(player(req)).map(toInvite) });
  });

  app.post('/invites/accept', async (req, reply) => {
    const { inviteId } = decodeBody(AcceptInviteRequestSchema, req.body);
    const room = rooms.acceptInvite(player(req), inviteId);
    await rooms.persistStartedRoom(room);
    return sendProto(reply, RoomSchema, toRoom(room));
  });
}
