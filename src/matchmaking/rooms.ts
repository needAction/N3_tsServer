import { randomInt, randomUUID } from 'node:crypto';
import type { BattleSetup, BattleSetupPusher } from '../battle/setupPush.js';
import { battleDefs } from '../content/battleDefs.js';
import { content } from '../content/store.js';
import type { MonsterDef } from '../generated/n3/v1/monster_pb.js';
import type { PlayerDef } from '../generated/n3/v1/player_pb.js';
import { battleMap, battleMaps, stageMaps, type BattleMap } from './map.js';

// 메모리 기반 방 / 초대 관리 (서버 1대 기준).
// 대기 중인 방과 초대는 재시작하면 사라진다. 시작된 방은 저장소(StartedRoomStore)에 저장해 두고 재시작 때 되살린다.
const ROOM_SIZE = 2;
const PRESENCE_TIMEOUT_MS = 10_000; // 생존 신호가 10초 이상 끊기면 대기 중인 방에서 내보냄
export const BATTLE_TIMEOUT_MS = 60 * 60_000; // 전투 결과가 이 시간 안에 오지 않으면 시작된 방을 지움
export const BATTLE_PRESENCE_PREPARED_TIMEOUT_MS = 10_000;
export const BATTLE_PRESENCE_RUNNING_TIMEOUT_MS = 60_000;
const INVITE_TTL_MS = 30_000;
export const MAX_TITLE_LENGTH = 20; // 방 제목 최대 글자 수 (유니코드 문자 기준)

export interface Room {
  roomId: string;
  roomNo: number; // 로비에 보이는 번호. 지금 있는 방끼리만 겹치지 않는다
  title: string; // 비어 있을 수 있음
  hostId: string;
  playerIds: string[];
  ready: Set<string>;
  // starting: 전투 서버로 전투 정보를 보내는 중 (몇 초). 끝나면 started, 실패하면 waiting 으로 돌아간다
  state: 'waiting' | 'starting' | 'started';
  seed: number; // 시작 전에는 0
  maps: BattleMap[]; // 이번 판의 모든 스테이지 맵 (진행 순서). 시작 전에는 비어 있음
  playerInfo?: PlayerDef; // 시작할 때 정한 플레이어·몬스터 정의. 시작 전에는 없음
  monsterInfo?: MonsterDef;
  startedAt: number;
  // 첫 Internal 생존 보고부터 감시를 시작합니다. 기존 전투 서버와 단계적으로 연동하기 위함입니다.
  battlePresence?: { phase: 'prepared' | 'running'; lastSeenAt: number };
}

export interface Invite {
  inviteId: string;
  fromId: string;
  toId: string;
  expiresAt: number;
}

/** 클라이언트 잘못으로 인한 실패. statusCode 가 그대로 HTTP 상태 코드가 된다. */
export class MatchError extends Error {
  constructor(
    readonly statusCode: 400 | 403 | 404 | 409 | 503,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

/**
 * 시작된 방 저장소. 메인 서버를 다시 시작해도 진행 중인 전투의 setup·결과 보고가 이어지게 한다.
 * index.ts 가 MongoDB 저장소(startedRooms.ts)를 연결한다. 연결하지 않으면 저장하지 않는다 (DB 없는 테스트).
 */
export interface StartedRoomStore {
  save(room: Room): Promise<void>;
  remove(roomId: string): Promise<void>;
}

let store: StartedRoomStore | undefined;

export function setStartedRoomStore(next: StartedRoomStore | undefined): void {
  store = next;
}

/**
 * 전투 서버로 전투 정보를 밀어 넣는 곳. index.ts 가 BATTLE_SERVER_URL 이 있을 때 연결한다.
 * 연결하지 않으면 보내지 않는다 (테스트, 전투 서버 없는 개발): 전투 서버는 첫 입장 때 /internal/battles/setup 으로 가져간다.
 */
let pusher: BattleSetupPusher | undefined;

export function setBattleSetupPusher(next: BattleSetupPusher | undefined): void {
  pusher = next;
}

/** 전투 서버로 보내는 전투 정보 (밀어 넣기와 /internal/battles/setup 이 같은 내용) */
export function toBattleSetup(room: Room): BattleSetup {
  // 맵 콘텐츠가 없으면 빈 맵 (테스트 환경). 전투 서버는 빈 맵을 거절한다
  const first = room.maps[0] ?? battleMap(new Uint8Array(), '');
  return {
    $typeName: 'n3.v1.BattleSetup',
    roomId: room.roomId,
    playerIds: [...room.playerIds],
    roomNo: room.roomNo,
    seed: room.seed,
    // 첫 맵은 stage 에도 들어 있다. stage 를 아직 읽지 않는 전투 서버도 1-1 로 시작할 수 있게 함께 보낸다
    mapData: first.data,
    mapSha256: first.sha256,
    startedAtMs: BigInt(room.startedAt),
    playerInfo: room.playerInfo,
    monsterInfo: room.monsterInfo,
    stage: stageMaps(room.maps),
  };
}

/** 씬이 바뀔 때 전투 서버가 받아 가는 스테이지 맵 묶음. 방이 시작될 때 정한 맵에서 꺼내므로 몇 번을 요청해도 같은 내용이다 */
export function getBattleStage(roomId: string, stageId: string): NonNullable<BattleSetup['stage']> {
  const stage = stageMaps(getStartedRoom(roomId).maps, stageId);
  if (!stage) throw new MatchError(400, 'unknown stage_id');
  return stage;
}

/** 시작된 방을 저장소에 저장. 같은 방을 여러 번 저장해도 된다 (시작 요청 재전송). */
export async function persistStartedRoom(room: Room): Promise<void> {
  if (room.state === 'started') await store?.save(room);
}

/** 저장소에서 시작된 방 삭제 (결과 저장 후) */
export async function removeStartedRoom(roomId: string): Promise<void> {
  await store?.remove(roomId);
}

/** 서버 시작 시 저장소에서 읽은 시작된 방을 메모리에 되살린다. 이미 있는 방은 건드리지 않는다. */
export function restoreStartedRoom(saved: Pick<Room, 'roomId' | 'roomNo' | 'hostId' | 'playerIds' | 'seed' | 'maps' | 'playerInfo' | 'monsterInfo' | 'startedAt'>): void {
  if (rooms.has(saved.roomId)) return;
  const used = [...rooms.values()].some((r) => r.roomNo === saved.roomNo);
  const room: Room = {
    ...saved,
    roomNo: saved.roomNo > 0 && !used ? saved.roomNo : nextRoomNo(), // 전투 서버에 보낸 번호를 되도록 유지
    title: '',
    playerIds: [...saved.playerIds],
    ready: new Set(),
    state: 'started',
  };
  rooms.set(room.roomId, room);
  for (const p of room.playerIds) if (!playerRoom.has(p)) playerRoom.set(p, room.roomId);
  noteExpiry(room.startedAt + BATTLE_TIMEOUT_MS + 1);
}

/** 테스트 전용: 메모리 상태를 비워 서버 재시작을 흉내 낸다 */
export function resetForTests(): void {
  rooms.clear();
  playerRoom.clear();
  lastSeen.clear();
  roomLastSeen.clear();
  invites.clear();
  starting.clear();
  if (expiryTimer) clearTimeout(expiryTimer);
  expiryTimer = undefined;
  expiryTimerAt = Infinity;
  nextExpiryAt = Infinity;
}

const rooms = new Map<string, Room>();
const playerRoom = new Map<string, string>(); // playerId -> roomId
const lastSeen = new Map<string, number>();
const roomLastSeen = new Map<string, number>(); // 로비 목록 조회는 룸 생존 신호가 아닙니다.
const invites = new Map<string, Invite>();

// ── 만료 예약 ──
// 주기적으로 전부 훑지 않고, 가장 빠른 만료 시각에만 타이머 하나를 건다 (아무것도 만료되지 않으면 검사하지 않음).
// 불변식: nextExpiryAt 은 모든 기록의 만료 시각 이하다. 새 기록은 noteExpiry() 로 앞당기고,
// 기록이 갱신되어 만료가 늦춰지면 그대로 두었다가 그 시각에 한 번 검사하면서 정확한 값으로 다시 계산한다.
let nextExpiryAt = Infinity;
let expiryTimer: ReturnType<typeof setTimeout> | undefined;
let expiryTimerAt = Infinity;
const MAX_TIMER_DELAY_MS = 2_147_483_647; // setTimeout 최대 지연

/** at 시각에 만료되는 기록이 생겼음을 알린다 */
function noteExpiry(at: number): void {
  if (at < nextExpiryAt) nextExpiryAt = at;
  scheduleExpiry();
}

function scheduleExpiry(): void {
  if (nextExpiryAt === Infinity) return;
  if (expiryTimer && expiryTimerAt <= nextExpiryAt) return; // 이미 같거나 더 이른 타이머가 있음
  if (expiryTimer) clearTimeout(expiryTimer);
  expiryTimerAt = nextExpiryAt;
  expiryTimer = setTimeout(() => {
    expiryTimer = undefined;
    expiryTimerAt = Infinity;
    expireDue(Date.now());
  }, Math.min(MAX_TIMER_DELAY_MS, Math.max(0, nextExpiryAt - Date.now())));
  expiryTimer.unref?.(); // 타이머 때문에 프로세스가 끝나지 않는 일이 없게
}

/** 테스트 전용: 다음 만료 검사 예정 시각 (없으면 Infinity) */
export function nextExpiryForTests(): number {
  return nextExpiryAt;
}

/** 만료 시각이 된 기록이 있을 때만 정리한다 (요청·전투 서버 보고·타이머에서 호출) */
function expireDue(now: number): void {
  if (now >= nextExpiryAt) expirePresence(now);
  else scheduleExpiry();
}

/** 요청 수신 전에 만료를 정리해야 오래된 방이 재접속으로 되살아나지 않습니다. */
export function touch(playerId?: string, now = Date.now(), roomHeartbeat = true): void {
  expireDue(now);
  if (!playerId) return;
  lastSeen.set(playerId, now);
  if (roomHeartbeat) roomLastSeen.set(playerId, now);
  noteExpiry(now + PRESENCE_TIMEOUT_MS);
}

/**
 * 만료 정리: 모든 기록을 검사해 지난 것을 지우고, 다음 만료 시각을 다시 계산해 타이머를 건다.
 * 평소에는 expireDue 가 만료 시각에만 부른다. 테스트는 시각을 넘겨 직접 불러 경계값을 확인한다.
 */
export function expirePresence(now = Date.now()): void {
  let next = Infinity;
  const consider = (at: number) => { if (at < next) next = at; };
  for (const [id, t] of lastSeen) {
    if (now - t >= PRESENCE_TIMEOUT_MS) lastSeen.delete(id);
    else consider(t + PRESENCE_TIMEOUT_MS);
  }
  for (const [id, t] of roomLastSeen) {
    if (now - t >= PRESENCE_TIMEOUT_MS) {
      // 시작 실패로 대기 상태에 복귀하면 다음 검사에서 정리할 수 있도록 기록을 보존합니다 (1초 뒤 다시 확인).
      if (findRoom(id)?.state === 'starting') {
        consider(now + 1_000);
        continue;
      }
      roomLastSeen.delete(id);
      // 전투 중에는 메인 서버로 요청이 없으므로 시작된 방은 그대로 둔다 (전투 서버 재시작 뒤 입장권을 다시 받아야 함).
      // 시작된 방은 전투 결과나 BATTLE_TIMEOUT_MS 로 정리된다.
      if (findRoom(id)?.state === 'waiting') leaveRoom(id);
    } else consider(t + PRESENCE_TIMEOUT_MS);
  }
  for (const room of rooms.values()) {
    if (room.state !== 'started') continue;
    const presence = room.battlePresence;
    const timeout = presence?.phase === 'running' ? BATTLE_PRESENCE_RUNNING_TIMEOUT_MS : BATTLE_PRESENCE_PREPARED_TIMEOUT_MS;
    const lostBattleServer = presence != null && now - presence.lastSeenAt >= timeout;
    if (!(lostBattleServer || now - room.startedAt > BATTLE_TIMEOUT_MS)) {
      consider(room.startedAt + BATTLE_TIMEOUT_MS + 1);
      if (presence) consider(presence.lastSeenAt + timeout);
      continue;
    }
    if (lostBattleServer && presence)
      console.warn(`[rooms] 전투 서버 생존 신호 끊김으로 방 정리: 방 ${room.roomId} #${room.roomNo}, 단계 ${presence.phase}, 마지막 신호 ${(now - presence.lastSeenAt) / 1000}초 전`);
    deleteRoom(room);
    // 만료된 전투를 서버 재시작 시 되살리지 않도록 저장 사본도 제거합니다.
    void removeStartedRoom(room.roomId).catch((err: unknown) =>
      console.warn('[rooms] 만료 전투 저장 사본 삭제 실패, TTL 정리 대기', room.roomId, err));
  }
  for (const [id, inv] of invites) {
    if (now > inv.expiresAt) invites.delete(id);
    else consider(inv.expiresAt + 1);
  }
  nextExpiryAt = next;
  scheduleExpiry();
}

/** 들어갈 수 있는 방 (대기 중 + 정원 미달), 방 번호 순 */
export function listRooms(): Room[] {
  return [...rooms.values()]
    .filter((r) => r.state === 'waiting' && r.playerIds.length < ROOM_SIZE)
    .sort((a, b) => a.roomNo - b.roomNo);
}

export function getMyRoom(playerId: string): Room {
  const room = findRoom(playerId);
  if (!room) throw new MatchError(404, 'not in a room');
  return room;
}

/** A: 방 만들기. 제목은 앞뒤 공백을 지우고, 줄바꿈 같은 제어 문자는 공백으로 바꾼다 */
export function createRoom(playerId: string, title = ''): Room {
  const clean = title.replace(/\p{Cc}/gu, ' ').trim();
  if ([...clean].length > MAX_TITLE_LENGTH) throw new MatchError(400, 'title is too long');
  ensureFree(playerId);
  return addRoom([playerId], clean);
}

/** B: 방 들어가기 */
export function joinRoom(playerId: string, roomId: string): Room {
  ensureFree(playerId);
  const room = rooms.get(roomId);
  if (!room || room.state !== 'waiting') throw new MatchError(404, 'room not found');
  if (room.playerIds.length >= ROOM_SIZE) throw new MatchError(400, 'room is full');
  room.playerIds.push(playerId);
  playerRoom.set(playerId, room.roomId);
  return room;
}

/** 입장 유저의 준비 / 준비 취소. 준비 상태만 바꾸고 시작은 방장의 startRoom 으로만 한다. */
export function setReady(playerId: string, ready: boolean): Room {
  const room = getMyRoom(playerId);
  if (room.hostId === playerId) throw new MatchError(400, 'host does not need to ready');
  if (room.state !== 'waiting') return room;
  if (ready) room.ready.add(playerId);
  else room.ready.delete(playerId);
  return room;
}

/**
 * 방장의 게임 시작. 방장 권한, WAITING 상태, 정원, 입장 유저 준비를 다시 확인한 뒤 STARTED 로 바꾼다.
 * 이미 시작된 방에 방장이 다시 요청하면 그 방을 그대로 돌려준다 (맵을 다시 만들지 않음).
 */
export async function startRoom(playerId: string): Promise<Room> {
  const room = getMyRoom(playerId);
  if (room.hostId !== playerId) throw new MatchError(403, 'only the host can start');
  if (room.state === 'started') return room;
  // 다른 시작 요청이 전투 서버에 보내는 중이면 그 결과를 같이 기다린다 (맵·시드는 한 번만 만든다)
  const pending = starting.get(room.roomId);
  if (pending) {
    await pending;
    return room;
  }
  if (room.playerIds.length < ROOM_SIZE) throw new MatchError(409, 'room is not full');
  if (!canStart(room)) throw new MatchError(409, 'players are not ready');
  await startOnce(room);
  return room;
}

/** 방장 시작 버튼 활성화 조건: WAITING, 정원 충족, 방장 외 모두 준비 */
export function canStart(room: Room): boolean {
  return (
    room.state === 'waiting' &&
    room.playerIds.length === ROOM_SIZE &&
    room.playerIds.every((p) => p === room.hostId || room.ready.has(p))
  );
}

/** 방 나가기. 방장이 나가면 방이 없어진다. */
export function leaveRoom(playerId: string): void {
  roomLastSeen.delete(playerId);
  const room = findRoom(playerId);
  if (!room) return;
  playerRoom.delete(playerId);
  if (room.state !== 'waiting') return;
  if (room.hostId === playerId) return deleteRoom(room);
  room.playerIds = room.playerIds.filter((p) => p !== playerId);
  room.ready.delete(playerId);
}

/** A -> B 초대 */
export function sendInvite(fromId: string, toId: string): Invite {
  if (!toId || fromId === toId) throw new MatchError(400, 'invalid target_id');
  const invite: Invite = { inviteId: randomUUID(), fromId, toId, expiresAt: Date.now() + INVITE_TTL_MS };
  noteExpiry(invite.expiresAt + 1);
  invites.set(invite.inviteId, invite);
  return invite;
}

export function listInvites(playerId: string): Invite[] {
  return [...invites.values()].filter((i) => i.toId === playerId);
}

/** B: 초대 수락 -> 두 사람이 들어간 방을 만들고 바로 시작. 전투 서버 전달에 실패하면 방을 지우고 503 */
export async function acceptInvite(playerId: string, inviteId: string): Promise<Room> {
  const invite = invites.get(inviteId);
  if (!invite || invite.toId !== playerId) throw new MatchError(404, 'invite not found');
  invites.delete(inviteId);
  if (!lastSeen.has(invite.fromId)) throw new MatchError(400, 'inviter is offline');
  ensureFree(invite.fromId);
  ensureFree(playerId);
  const room = addRoom([invite.fromId, playerId], '');
  try {
    await startOnce(room);
  } catch (err) {
    deleteRoom(room);
    throw err;
  }
  return room;
}

/** 전투 서버용: 시작된 방 조회. 없으면 404 */
export function getStartedRoom(roomId: string): Room {
  const room = findStartedRoom(roomId);
  if (!room) throw new MatchError(404, 'battle not found');
  return room;
}

/** 전투 서버 전용 상태 보고. 클라이언트 요청으로 전투 생존 시간을 갱신할 수 없습니다. */
export function reportBattlePresence(roomId: string, phase: 'prepared' | 'running', now = Date.now()): boolean {
  if (!roomId.trim()) throw new MatchError(400, 'room_id is required');
  // 늦은 보고로 이미 만료된 전투를 되살리지 않습니다 (만료 시각이 지났으면 먼저 정리).
  expireDue(now);
  const room = rooms.get(roomId);
  if (!room) throw new MatchError(404, 'battle not found');
  if (room.state !== 'started') throw new MatchError(409, 'battle is not prepared');
  const nextPhase = room.battlePresence?.phase === 'running' ? 'running' : phase;
  const changed = room.battlePresence?.phase !== nextPhase;
  room.battlePresence = { phase: nextPhase, lastSeenAt: now };
  noteExpiry(now + (nextPhase === 'running' ? BATTLE_PRESENCE_RUNNING_TIMEOUT_MS : BATTLE_PRESENCE_PREPARED_TIMEOUT_MS));
  return changed;
}

/** 시작된 방 조회. 없으면 undefined (결과 저장 후 재전송 판별용) */
export function findStartedRoom(roomId: string): Room | undefined {
  const room = rooms.get(roomId);
  return room?.state === 'started' ? room : undefined;
}

/** 전투가 끝난 방을 지운다 */
export function finishRoom(room: Room): void {
  deleteRoom(room);
}

export function isReady(room: Room, playerId: string): boolean {
  return room.state === 'started' || playerId === room.hostId || room.ready.has(playerId);
}

function findRoom(playerId: string): Room | undefined {
  const roomId = playerRoom.get(playerId);
  return roomId ? rooms.get(roomId) : undefined;
}

/** 대기 중인 방에 있으면 실패. 이미 시작된 방에 있으면 그 방에서 빠진다. */
function ensureFree(playerId: string): void {
  const room = findRoom(playerId);
  if (room?.state === 'waiting') throw new MatchError(400, 'already in a room');
  playerRoom.delete(playerId);
}

/** 지금 있는 방이 쓰지 않는 가장 작은 번호 (1부터) */
function nextRoomNo(): number {
  const used = new Set([...rooms.values()].map((r) => r.roomNo));
  let no = 1;
  while (used.has(no)) no++;
  return no;
}

function addRoom(playerIds: string[], title: string): Room {
  const room: Room = {
    roomId: randomUUID(),
    roomNo: nextRoomNo(),
    title,
    hostId: playerIds[0],
    playerIds,
    ready: new Set(),
    state: 'waiting',
    seed: 0,
    maps: [],
    startedAt: 0,
  };
  rooms.set(room.roomId, room);
  for (const p of playerIds) playerRoom.set(p, room.roomId);
  return room;
}

function deleteRoom(room: Room): void {
  rooms.delete(room.roomId);
  for (const p of room.playerIds) {
    if (playerRoom.get(p) === room.roomId) {
      playerRoom.delete(p);
      roomLastSeen.delete(p);
    }
  }
}

/** 진행 중인 시작 (roomId -> 전투 서버 전달 결과) */
const starting = new Map<string, Promise<void>>();

function startOnce(room: Room): Promise<void> {
  const task = start(room).finally(() => starting.delete(room.roomId));
  starting.set(room.roomId, task);
  return task;
}

/**
 * 방 시작: 시드를 만들고 이번 판의 맵(모든 스테이지)을 정한 뒤 첫 스테이지를 전투 서버로 밀어 넣는다. 전투 서버가 확인(ack)해야 STARTED 가 된다.
 * 실패하면 방을 WAITING 으로 되돌리고 503 (방장이 다시 시작하면 새 시드로 다시 보낸다.
 * 전투 서버는 아무도 들어오지 않은 방이면 새 내용으로 바꾼다).
 * 시드·맵은 전투 서버에만 간다. 클라이언트는 맵을 전투 서버에서 받는다.
 */
async function start(room: Room): Promise<void> {
  room.state = 'starting';
  room.seed = randomInt(1, 2 ** 32);
  room.maps = battleMaps();
  Object.assign(room, battleDefs(content()));
  room.startedAt = Date.now();
  try {
    await pusher?.push(toBattleSetup(room));
  } catch (err) {
    room.state = 'waiting';
    room.seed = 0;
    room.maps = [];
    room.playerInfo = undefined;
    room.monsterInfo = undefined;
    room.startedAt = 0;
    throw new MatchError(503, 'battle server unavailable', { cause: err });
  }
  room.state = 'started';
  noteExpiry(room.startedAt + BATTLE_TIMEOUT_MS + 1);
}
