import type { MessageInitShape } from '@bufbuild/protobuf';
import type { FastifyInstance } from 'fastify';
import {
  AcceptInviteRequestSchema,
  InviteListSchema,
  InviteRequestSchema,
  InviteSchema,
  JoinRoomRequestSchema,
  PlayerRequestSchema,
  RoomListSchema,
  RoomSchema,
  RoomState,
  SetReadyRequestSchema,
} from '../../generated/n3/v1/room_pb.js';
import * as rooms from '../../matchmaking/rooms.js';
import { decodeBody, sendProto } from '../protobuf.js';

const toRoom = (r: rooms.Room): MessageInitShape<typeof RoomSchema> => ({
  roomId: r.roomId,
  hostId: r.hostId,
  members: r.playerIds.map((playerId) => ({ playerId, ready: rooms.isReady(r, playerId) })),
  state: r.state === 'started' ? RoomState.STARTED : RoomState.WAITING,
  canStart: rooms.canStart(r),
});

const toInvite = (i: rooms.Invite): MessageInitShape<typeof InviteSchema> => ({
  inviteId: i.inviteId,
  fromId: i.fromId,
  toId: i.toId,
});

/** player_id 가 비어 있으면 400, 있으면 접속 시각 갱신 */
function player(playerId: string): string {
  if (!playerId) throw new rooms.MatchError(400, 'player_id required');
  rooms.touch(playerId);
  return playerId;
}

export async function roomRoutes(app: FastifyInstance): Promise<void> {
  app.get('/rooms', async (_req, reply) => {
    rooms.touch();
    return sendProto(reply, RoomListSchema, { rooms: rooms.listRooms().map(toRoom) });
  });

  app.post('/rooms/create', async (req, reply) => {
    const { playerId } = decodeBody(PlayerRequestSchema, req.body);
    return sendProto(reply, RoomSchema, toRoom(rooms.createRoom(player(playerId))));
  });

  app.post('/rooms/join', async (req, reply) => {
    const { playerId, roomId } = decodeBody(JoinRoomRequestSchema, req.body);
    return sendProto(reply, RoomSchema, toRoom(rooms.joinRoom(player(playerId), roomId)));
  });

  app.post('/rooms/ready', async (req, reply) => {
    const { playerId, ready } = decodeBody(SetReadyRequestSchema, req.body);
    return sendProto(reply, RoomSchema, toRoom(rooms.setReady(player(playerId), ready)));
  });

  app.post('/rooms/start', async (req, reply) => {
    const { playerId } = decodeBody(PlayerRequestSchema, req.body);
    const room = rooms.startRoom(player(playerId));
    // 저장에 실패하면 500. 방은 메모리에서 시작된 상태이므로 방장이 다시 요청하면 같은 방으로 다시 저장한다
    await rooms.persistStartedRoom(room);
    return sendProto(reply, RoomSchema, toRoom(room));
  });

  app.post('/rooms/mine', async (req, reply) => {
    const { playerId } = decodeBody(PlayerRequestSchema, req.body);
    return sendProto(reply, RoomSchema, toRoom(rooms.getMyRoom(player(playerId))));
  });

  app.post('/rooms/leave', async (req, reply) => {
    const { playerId } = decodeBody(PlayerRequestSchema, req.body);
    rooms.leaveRoom(player(playerId));
    return reply.code(204).send();
  });

  app.post('/invites', async (req, reply) => {
    const { playerId, targetId } = decodeBody(InviteRequestSchema, req.body);
    return sendProto(reply, InviteSchema, toInvite(rooms.sendInvite(player(playerId), targetId)));
  });

  app.post('/invites/list', async (req, reply) => {
    const { playerId } = decodeBody(PlayerRequestSchema, req.body);
    return sendProto(reply, InviteListSchema, { invites: rooms.listInvites(player(playerId)).map(toInvite) });
  });

  app.post('/invites/accept', async (req, reply) => {
    const { playerId, inviteId } = decodeBody(AcceptInviteRequestSchema, req.body);
    const room = rooms.acceptInvite(player(playerId), inviteId);
    await rooms.persistStartedRoom(room);
    return sendProto(reply, RoomSchema, toRoom(room));
  });
}
