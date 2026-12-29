// 개발용 OpenAPI 문서. 라우트 스키마 대신 여기서 정적으로 만든다.
// - 메시지 스키마는 생성된 protobuf 디스크립터에서 뽑으므로 .proto 와 어긋나지 않는다.
// - 경로별 상태 코드와 설명만 손으로 관리한다. 라우트를 추가하면 OPERATIONS 에도 추가해야 한다 (test/openapi.test.ts 가 확인).
import type { StaticDocumentSpec } from '@fastify/swagger';
import { create, ScalarType, toBinary, type DescEnum, type DescField, type DescMessage, type MessageInitShape } from '@bufbuild/protobuf';
import {
  LoginRequestSchema,
  LoginResponseSchema,
  RegisterRequestSchema,
  RegisterResponseSchema,
} from '../generated/n3/v1/auth_pb.js';
import { ErrorResponseSchema, HealthResponseSchema } from '../generated/n3/v1/common_pb.js';
import { BattleAbortReason, BattleAbortSchema, BattleResultSchema, BattleSetupRequestSchema, BattleSetupSchema, BattleStageRequestSchema, StageMapsSchema, BattlePresenceSchema, BattlePresencePhase } from '../generated/n3/v1/internal_pb.js';
import {
  AcceptInviteRequestSchema,
  CreateRoomRequestSchema,
  InviteListSchema,
  InviteRequestSchema,
  InviteSchema,
  JoinRoomRequestSchema,
  RoomListSchema,
  RoomSchema,
  SetReadyRequestSchema,
} from '../generated/n3/v1/room_pb.js';
import { BattleTicketSchema } from '../generated/n3/v1/ticket_pb.js';
import { PROTOBUF_CONTENT_TYPE } from './protobuf.js';

export const DOCS_PREFIX = '/docs';
const INTERNAL_KEY_HEADER = 'x-internal-key';

type Json = Record<string, unknown>;

interface Operation {
  method: 'get' | 'post';
  path: string;
  tag: 'health' | 'auth' | 'rooms' | 'invites' | 'internal';
  summary: string;
  description?: string;
  request?: { schema: DescMessage; example: Json };
  /** 200 응답 메시지. 없으면 204 (본문 없음) */
  response?: DescMessage;
  /** 실패 상태 코드 -> 발생 조건. 응답 본문은 항상 n3.v1.ErrorResponse */
  errors: Partial<Record<400 | 401 | 403 | 404 | 409 | 429 | 503, string>>;
}

const UNAUTHORIZED = 'Authorization: Bearer <access_token> 이 없거나 틀림 / 만료 / 다시 로그인해 무효가 됨';

/** BattleSetup 응답 읽는 법. 값은 예시이고 실제 값은 content/ 의 기획 JSON 을 따른다 */
const BATTLE_SETUP_GUIDE = [
  '**전투 정보 구성**',
  '',
  '| 필드 | 내용 | 원본 |',
  '| --- | --- | --- |',
  '| `map_data`, `map_sha256` | 첫 맵 `stage_01_01` (`n3.v1.MapDefinition` 바이트와 해시) | `content/n3.v1.MapDefinition/` |',
  '| `stage` | 첫 스테이지의 맵 전부 (`stage_01_01` ~ `stage_01_마지막`)와 다음 스테이지 ID | `content/n3.v1.MapDefinition/` |',
  '| `player_info` | 플레이어 정의 (`n3.v1.PlayerDef`) | `content/n3.v1.PlayerDef/` |',
  '| `monster_info` | 몬스터 정의 (`n3.v1.MonsterDef`) | `content/n3.v1.MonsterDef/` |',
  '',
  '- `map_sha256` 은 `map_data` 만 확인한다. `stage.maps` 는 맵마다 `map_sha256` 이 따로 있다. `player_info`·`monster_info` 는 콘텐츠가 없거나 이 필드가 생기기 전에 시작된 방이면 없다.',
  '- 무기·공격 종류마다 다른 값은 optional 이다. 그 종류에 없는 값은 오지 않는다 (0 과 구분).',
  '',
  '**몬스터 전투 동작** (`monster_info.monsters[].actions`)',
  '',
  '| 필드 | 기획 JSON 키 | 뜻 |',
  '| --- | --- | --- |',
  '| `idle` | `idle` | 대기 |',
  '| `run` | `run` | 이동·추적 |',
  '| `warning_signs` | `warningSigns` | 전조증상. 공격 시작부터 판정(발사) 전까지 |',
  '| `attack` | `attack` | 공격 판정(발사)과 그 뒤 회복 |',
  '| `death` | `death` | 사망 |',
  '',
  '- 몬스터 종류마다 다섯 동작이 모두 온다. `animations` 가 비어 있으면 아직 정해지지 않은 동작이다.',
  '- 전조 시간은 `attack.windup_seconds`, 없으면 `attack.tracking_seconds` + `attack.direction_locked_seconds` 다 (여기의 `attack` 은 수치 `MonsterStats.attack`).',
  '- 전투 서버까지만 전달된다. 클라이언트가 받는 메시지에는 없다.',
  '',
  '**응답 예시** (`protoc --decode` 출력 일부, 값은 예시)',
  '',
  '```text',
  'room_id: "ROOM_ID"',
  'player_ids: "alice"',
  'player_ids: "bob"',
  'player_info {',
  '  source_revision: "player-v0.5"',
  '  health { max_hp: 100 initial_hp: 100 }',
  '  weapons { id: "rifle" slot: 1 trigger: "automatic" damage_per_bullet: 10 }',
  '}',
  'monster_info {',
  '  source_revision: "monster-v0.24"',
  '  common { spawn_warning_seconds: 0.8 }',
  '  monsters {',
  '    id: "charger" max_hp: 55',
  '    attack { kind: "charge" damage_per_hit: 14 tracking_seconds: 0.45 direction_locked_seconds: 0.55 }',
  '    actions {',
  '      idle { animations: "Idle" }',
  '      run { animations: "Run" }',
  '      warning_signs { animations: "ChargeStart" }',
  '      attack { animations: "ChargeLoop" animations: "Impact" }',
  '      death { animations: "Death01" animations: "Death02" }',
  '    }',
  '  }',
  '}',
  '```',
].join('\n');

/** 필드 번호만으로 뜻을 알기 어려운 필드의 설명 (메시지 이름.필드 이름). 스키마 설명에 덧붙인다 */
const FIELD_NOTES: Record<string, string> = {
  'n3.v1.BattleSetup.player_info': '플레이어 정의. 콘텐츠가 없으면 없음',
  'n3.v1.BattleSetup.monster_info': '몬스터 정의. 콘텐츠가 없으면 없음',
  'n3.v1.BattleSetup.stage': '첫 스테이지의 맵 전부. 다음 스테이지는 /internal/battles/stage 로 받음',
  'n3.v1.StageMaps.stage_id': '예: stage_01, stage_boss',
  'n3.v1.StageMaps.next_stage_id': '다음 씬 전환 때 요청할 스테이지. 비어 있으면 마지막',
  'n3.v1.PlayerDef.source_revision': '기획 버전. 예: player-v0.5',
  'n3.v1.PlayerDef.weapons': '무기 목록. id 로 구분',
  'n3.v1.PlayerWeapon.id': 'rifle, shotgun, blade',
  'n3.v1.PlayerWeapon.trigger': 'automatic, singlePress',
  'n3.v1.PlayerTeamDistanceTier.id': 'near, mid, far',
  'n3.v1.MonsterDef.source_revision': '기획 버전. 예: monster-v0.24',
  'n3.v1.MonsterDef.common': '모든 몬스터에 같이 적용되는 값',
  'n3.v1.MonsterDef.monsters': '종류별 능력치·공격·전투 동작. id 로 구분',
  'n3.v1.MonsterStats.actions': '전투 동작 5가지: idle, run, warning_signs(전조증상), attack, death. 애니메이션 이름이 비어 있으면 아직 정해지지 않은 값',
  'n3.v1.MonsterStats.id': 'melee, ranged, laser, charger, grabber',
  'n3.v1.MonsterActions.idle': '대기',
  'n3.v1.MonsterActions.run': '이동·추적',
  'n3.v1.MonsterActions.warning_signs': '전조증상. 공격 시작부터 판정(발사) 전까지. 등장 경고(MonsterCommon.spawn_warning_seconds)와 다름',
  'n3.v1.MonsterActions.attack': '공격 판정(발사)과 그 뒤 회복',
  'n3.v1.MonsterActions.death': '사망',
  'n3.v1.MonsterAction.animations': 'Unity Animator 상태 이름. attack·warning_signs 는 이어서 재생하는 순서, death 는 쓰러지는 방향에 따라 하나를 고르는 후보. 비어 있으면 아직 정해지지 않음',
  'n3.v1.MonsterAttack.kind': 'sector, projectileFan, instantBeam, charge(돌진), grab(포획). 종류에 따라 오는 필드가 다름',
};

const OPERATIONS: Operation[] = [
  {
    method: 'post',
    path: '/internal/battles/presence',
    tag: 'internal',
    summary: '전투 서버의 방 준비·게임 진행 상태 및 생존 신호',
    description: '방별로 1~3초마다 전송한다. PREPARED(1)는 방 준비, RUNNING(2)은 실제 게임 진행을 뜻하며 준비 ACK와 구분된다. ' +
      'RUNNING 이후 늦게 온 PREPARED는 진행 상태를 되돌리지 않는다. 메인 서버 수신 시각으로 생존 시간을 계산한다. ' +
      '첫 상태 보고부터 감시가 활성화되며, 준비 중 10초, 전투 중 60초 이상 끊기면 방·계정 연결·저장 사본을 정리한다. 만료된 방을 늦은 보고로 되살리지 않는다. ' +
      '기존 전투 서버와의 호환을 위해 한 번도 보고하지 않은 방은 종전 1시간 만료 정책을 유지한다. 정상 종료와 중단은 기존 result/abort API로 보고한다.',
    request: { schema: BattlePresenceSchema, example: { roomId: 'ROOM_ID', phase: BattlePresencePhase.RUNNING } },
    errors: { 400: 'room_id가 비었거나 phase가 유효하지 않음', 401: '내부 API 키가 없거나 틀림', 404: '없거나 이미 정리된 방', 409: '아직 준비되지 않은 대기방 또는 준비 중인 방' },
  },
  {
    method: 'get',
    path: '/health',
    tag: 'health',
    summary: '서버 상태 확인',
    response: HealthResponseSchema,
    errors: {},
  },
  {
    method: 'post',
    path: '/auth/register',
    tag: 'auth',
    summary: '회원가입',
    description:
      '결과는 항상 200 이고 응답의 `error` 로 구분한다: 0 성공, 1 이미 있는 아이디, 2 아이디 형식 틀림, 3 비밀번호 형식 틀림. ' +
      '아이디는 4~20자 영문·숫자·밑줄(대소문자 구분), 비밀번호는 8~64자. 비밀번호는 scrypt 해시로만 저장한다.',
    request: { schema: RegisterRequestSchema, example: { id: 'alice', password: 'password123' } },
    response: RegisterResponseSchema,
    errors: { 429: '같은 IP 에서 1분에 10번 넘게 요청' },
  },
  {
    method: 'post',
    path: '/auth/login',
    tag: 'auth',
    summary: '로그인',
    description:
      '결과는 항상 200 이고 응답의 `error` 로 구분한다: 0 성공, 1 없는 아이디, 2 비밀번호 틀림. ' +
      '성공하면 `access_token` 을 준다. 방·초대 API 의 `Authorization: Bearer` 헤더에 넣는다. ' +
      '로그인할 때마다 새 토큰이 나오고 그 아이디의 이전 토큰은 무효가 된다 (12시간 후 만료).',
    request: { schema: LoginRequestSchema, example: { id: 'alice', password: 'password123' } },
    response: LoginResponseSchema,
    errors: { 429: '같은 IP 에서 1분에 30번, 또는 같은 아이디로 1분에 10번 넘게 요청' },
  },
  {
    method: 'get',
    path: '/rooms',
    tag: 'rooms',
    summary: '입장 가능한 방 목록 (WAITING, 정원 미달), 방 번호 순',
    description: '목록 조회는 룸 생존 신호를 갱신하지 않는다. 대기방에서는 /rooms/mine을 사용한다.',
    response: RoomListSchema,
    errors: { 401: UNAUTHORIZED },
  },
  {
    method: 'post',
    path: '/rooms/create',
    tag: 'rooms',
    summary: '방 만들기 (만든 사람이 방장)',
    description:
      '본문은 없어도 된다 (제목 없는 방). 제목은 앞뒤 공백을 지우고 최대 20자. ' +
      '방 번호(`room_no`)는 지금 있는 방이 쓰지 않는 가장 작은 번호(1부터)를 받는다.',
    request: { schema: CreateRoomRequestSchema, example: { title: '한 판 하실 분' } },
    response: RoomSchema,
    errors: { 400: '이미 대기 중인 방에 있음 / 제목이 20자를 넘음', 401: UNAUTHORIZED },
  },
  {
    method: 'post',
    path: '/rooms/join',
    tag: 'rooms',
    summary: '방 입장 (입장 유저는 미준비 상태)',
    request: { schema: JoinRoomRequestSchema, example: { roomId: 'ROOM_ID' } },
    response: RoomSchema,
    errors: { 400: '이미 대기 중인 방에 있음 / 방이 가득 참', 401: UNAUTHORIZED, 404: '방이 없거나 이미 시작됨' },
  },
  {
    method: 'post',
    path: '/rooms/ready',
    tag: 'rooms',
    summary: '입장 유저의 준비 / 준비 취소',
    description:
      '준비 상태만 바꾸며 방은 WAITING 을 유지한다. 준비하면 응답의 `can_start` 가 true 가 된다. ' +
      '방장은 준비 요청을 보내지 않는다. 시작된 방에 보내면 변경 없이 방을 돌려준다.',
    request: { schema: SetReadyRequestSchema, example: { ready: true } },
    response: RoomSchema,
    errors: { 400: '방장이 요청함', 401: UNAUTHORIZED, 404: '방에 있지 않음' },
  },
  {
    method: 'post',
    path: '/rooms/start',
    tag: 'rooms',
    summary: '방장 전용 게임 시작',
    description:
      '서버가 방장 권한, WAITING 상태, 2인 정원, 입장 유저의 준비를 다시 확인한 뒤 시드를 만들고 이번 판의 맵을 정한다. ' +
      '그 다음 전투 서버로 전투 정보(`n3.v1.BattleSetup`: 참가자, 방 번호, 시드, 맵 바이트와 sha256, 플레이어·몬스터 정의)를 밀어 넣고, ' +
      '전투 서버가 같은 해시로 확인(ack)하면 STARTED 로 바꾼다 (보통 수십 ms, 재시도 포함 최대 약 6초). ' +
      '이미 시작된 방에 방장이 다시 요청하면 맵을 다시 만들지 않고 같은 방을 200 으로 돌려준다. 보내는 중에 온 요청은 같은 결과를 기다린다. ' +
      '응답에는 맵이 없다. 클라이언트는 STARTED 를 확인하면 전투 서버에 접속해 맵을 받는다.',
    response: RoomSchema,
    errors: {
      401: UNAUTHORIZED,
      403: '방장이 아님 (입장 유저의 시작 요청)',
      404: '방에 있지 않음',
      409: '정원 미달 (방장 혼자) / 입장 유저가 준비하지 않음 (미준비, 준비 취소, 퇴장 직후)',
      503: '전투 서버에 전투 정보를 넘기지 못함 (`BATTLE_SERVER_UNAVAILABLE`). 방은 WAITING 으로 돌아가며, 잠시 뒤 다시 시작하면 된다',
    },
  },
  {
    method: 'post',
    path: '/rooms/mine',
    tag: 'rooms',
    summary: '내 방 상태 (1~3초 폴링용)',
    description: 'Unity 는 이 응답의 `state`, `can_start` 로 화면을 갱신한다. 대기방 생존 신호가 10초 이상 없으면 서버가 정리한다(가장 빠른 만료 시각에 맞춘 타이머로 검사). STARTED 가 되면 room_id 로 전투 서버에 접속한다. 전투방 생존 여부는 전투 서버의 Internal 상태 보고로 관리한다.',
    response: RoomSchema,
    errors: { 401: UNAUTHORIZED, 404: '방에 있지 않음' },
  },
  {
    method: 'post',
    path: '/rooms/leave',
    tag: 'rooms',
    summary: '방 나가기. 방장이 나가면 방 삭제',
    description: '방에 없어도 204.',
    errors: { 401: UNAUTHORIZED },
  },
  {
    method: 'post',
    path: '/rooms/battle-ticket',
    tag: 'rooms',
    summary: '전투 서버 입장권 (시작된 방의 참가자만)',
    description:
      '메인 서버가 Ed25519 로 서명한 1회용 입장권 (60초 유효). 클라이언트는 내용을 해석하지 않고 전투 서버 `JoinBattleRequest.ticket` 에 그대로 넣는다. ' +
      '전투 서버에 접속(재접속 포함)할 때마다 새로 받는다.',
    response: BattleTicketSchema,
    errors: { 401: UNAUTHORIZED, 404: '방에 있지 않음', 409: '방이 아직 시작되지 않음' },
  },
  {
    method: 'post',
    path: '/invites',
    tag: 'invites',
    summary: '초대 보내기 (30초 후 만료)',
    request: { schema: InviteRequestSchema, example: { targetId: 'bob' } },
    response: InviteSchema,
    errors: { 400: 'target_id 가 비었거나 자기 자신', 401: UNAUTHORIZED },
  },
  {
    method: 'post',
    path: '/invites/list',
    tag: 'invites',
    summary: '받은 초대 목록 (로비 폴링용)',
    response: InviteListSchema,
    errors: { 401: UNAUTHORIZED },
  },
  {
    method: 'post',
    path: '/invites/accept',
    tag: 'invites',
    summary: '초대 수락. 두 사람의 방이 만들어지고 바로 시작',
    request: { schema: AcceptInviteRequestSchema, example: { inviteId: 'INVITE_ID' } },
    response: RoomSchema,
    errors: {
      400: '초대한 유저가 접속 중이 아님 / 둘 중 한 명이 대기 중인 방에 있음',
      401: UNAUTHORIZED,
      404: '초대가 없거나 만료됨',
      503: '전투 서버에 전투 정보를 넘기지 못함 (`BATTLE_SERVER_UNAVAILABLE`). 방은 지워지며, 다시 초대하면 된다',
    },
  },
  {
    method: 'post',
    path: '/internal/battles/setup',
    tag: 'internal',
    summary: '[전투 서버] 전투 정보 다시 받기 (예비 경로)',
    description:
      '보통은 방이 시작될 때 메인 서버가 전투 서버 `POST /battles/setup` 으로 같은 `BattleSetup` 을 밀어 넣는다. ' +
      '이 API 는 전투 서버가 모르는 방으로 입장 요청이 왔을 때(전투 서버 재시작, `BATTLE_SERVER_URL` 을 비운 개발 환경) 쓴다. ' +
      '받은 쪽은 sha256(map_data) == map_sha256 을 확인한다. 플레이어·몬스터 정의는 맵과 별도로 player_info·monster_info 에 들어 있다.\n\n' +
      BATTLE_SETUP_GUIDE,
    request: { schema: BattleSetupRequestSchema, example: { roomId: 'ROOM_ID' } },
    response: BattleSetupSchema,
    errors: { 401: `${INTERNAL_KEY_HEADER} 헤더가 없거나 틀림`, 404: '시작된 방이 없음' },
  },
  {
    method: 'post',
    path: '/internal/battles/stage',
    tag: 'internal',
    summary: '[전투 서버] 씬 전환: 다음 스테이지 맵 받기',
    description:
      '스테이지 번호가 바뀌어 씬을 전환할 때 부른다. 그 스테이지의 맵 전부(`stage_02_01` ~ `stage_02_마지막`)를 진행 순서로 돌려준다. ' +
      '`stage_id` 에는 앞서 받은 `StageMaps.next_stage_id` 를 넣는다. 응답의 `next_stage_id` 가 비어 있으면 마지막 스테이지다. ' +
      '방이 시작될 때 정한 맵이라 여러 번 불러도 같은 내용이다. 받은 쪽은 맵마다 sha256(map_data) == map_sha256 을 확인하고, 다르면 다시 요청한다.',
    request: { schema: BattleStageRequestSchema, example: { roomId: 'ROOM_ID', stageId: 'stage_02' } },
    response: StageMapsSchema,
    errors: { 400: '이 방에 없는 stage_id', 401: `${INTERNAL_KEY_HEADER} 헤더가 없거나 틀림`, 404: '시작된 방이 없음' },
  },
  {
    method: 'post',
    path: '/internal/battles/result',
    tag: 'internal',
    summary: '[전투 서버] 전투 결과 보고',
    description: '방마다 한 건만 저장된다. 같은 결과(승자 집합이 같음)를 다시 보내면 204.',
    request: { schema: BattleResultSchema, example: { roomId: 'ROOM_ID', winnerIds: ['alice'] } },
    errors: {
      400: '승자가 방 참가자가 아님',
      401: `${INTERNAL_KEY_HEADER} 헤더가 없거나 틀림`,
      404: '시작된 방도 저장된 결과도 없음',
      409: '이미 다른 결과가 저장됨',
    },
  },
  {
    method: 'post',
    path: '/internal/battles/abort',
    tag: 'internal',
    summary: '[전투 서버] 전투 무산 보고',
    description:
      '맵·씬 준비 실패, 준비 응답 없음, 참가자 전원 이탈처럼 결과 없이 끝난 전투. 협동 게임이라 전적은 남기지 않고 시작된 방만 지운다. ' +
      '이미 정리된 방(재전송, 결과 저장 후, 시작 후 1시간 경과)도 204.',
    request: {
      schema: BattleAbortSchema,
      example: { roomId: 'ROOM_ID', reason: BattleAbortReason.LOAD_FAILED, detail: 'alice: 전투 씬 준비 실패' },
    },
    errors: { 400: 'reason 이 UNSPECIFIED', 401: `${INTERNAL_KEY_HEADER} 헤더가 없거나 틀림` },
  },
];

/** OpenAPI 문서에 들어간 (method, path) 목록. 테스트에서 실제 라우트와 비교한다. */
export const DOCUMENTED_ROUTES = OPERATIONS.map((o) => ({ method: o.method.toUpperCase(), path: o.path }));

// ---- protobuf 디스크립터 -> OpenAPI 스키마 ----

const ref = (typeName: string) => ({ $ref: `#/components/schemas/${typeName}` });

function scalarSchema(t: ScalarType): Json {
  switch (t) {
    case ScalarType.STRING:
      return { type: 'string' };
    case ScalarType.BOOL:
      return { type: 'boolean' };
    case ScalarType.BYTES:
      return { type: 'string', format: 'byte' };
    case ScalarType.DOUBLE:
    case ScalarType.FLOAT:
      return { type: 'number' };
    case ScalarType.INT64:
    case ScalarType.UINT64:
    case ScalarType.SINT64:
    case ScalarType.FIXED64:
    case ScalarType.SFIXED64:
      return { type: 'integer', format: 'int64' };
    default:
      return { type: 'integer', format: 'int32' };
  }
}

function enumSchema(e: DescEnum): Json {
  return {
    type: 'string',
    enum: e.values.map((v) => v.name),
    description: `enum ${e.typeName}: ${e.values.map((v) => `${v.name}=${v.number}`).join(', ')}`,
  };
}

function fieldSchema(f: DescField, collect: (d: DescMessage | DescEnum) => void): Json {
  const item = (kind: 'scalar' | 'enum' | 'message', scalar?: ScalarType, en?: DescEnum, msg?: DescMessage): Json => {
    if (kind === 'enum') return (collect(en!), ref(en!.typeName));
    if (kind === 'message') return (collect(msg!), ref(msg!.typeName));
    return scalarSchema(scalar!);
  };
  switch (f.fieldKind) {
    case 'scalar':
      return item('scalar', f.scalar);
    case 'enum':
      return item('enum', undefined, f.enum);
    case 'message':
      return item('message', undefined, undefined, f.message);
    case 'list':
      return { type: 'array', items: item(f.listKind, f.scalar, f.enum, f.message) };
    case 'map':
      return { type: 'object', additionalProperties: item(f.mapKind, f.scalar, f.enum, f.message) };
  }
}

/** 디스크립터마다 components.schemas 항목을 만든다 (중첩 메시지·enum 포함) */
function buildSchemas(roots: DescMessage[]): Record<string, Json> {
  const schemas: Record<string, Json> = {};
  const collect = (d: DescMessage | DescEnum): void => {
    if (schemas[d.typeName]) return;
    if (d.kind === 'enum') {
      schemas[d.typeName] = enumSchema(d);
      return;
    }
    schemas[d.typeName] = {}; // 순환 참조 대비 자리 확보
    const properties: Record<string, Json> = {};
    for (const f of d.fields) {
      // $ref 옆에 설명을 둘 수 없으므로 allOf 로 감싼다
      const s = fieldSchema(f, collect);
      const note = [`field ${f.number}`, f.proto.proto3Optional && 'optional (없을 수 있음)', FIELD_NOTES[`${d.typeName}.${f.name}`]].filter(Boolean).join('. ');
      properties[f.name] = '$ref' in s ? { allOf: [s], description: note } : { ...s, description: note };
    }
    schemas[d.typeName] = {
      type: 'object',
      description: `protobuf message \`${d.typeName}\` (proto/${d.file.name}.proto). 실제 전송은 이 메시지의 바이너리 인코딩이다.`,
      properties,
      'x-protobuf-message': d.typeName,
    };
  };
  roots.forEach(collect);
  return schemas;
}

// ---- 바이너리 요청 예시 ----

const needsToken = (op: Operation) => op.tag === 'rooms' || op.tag === 'invites';

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex').replace(/(..)(?!$)/g, '$1 ');

/** 평평한 요청 메시지(문자열·bool·반복 문자열)를 protobuf 텍스트 형식으로 */
function textFormat(schema: DescMessage, example: Json): string {
  return schema.fields
    .flatMap((f) => {
      const v = example[f.localName];
      const values = Array.isArray(v) ? v : v === undefined ? [] : [v];
      return values.map((x) => `${f.name}: ${typeof x === 'string' ? JSON.stringify(x) : String(x)}`);
    })
    .join(' ');
}

function requestExample(op: Operation, schema: DescMessage, example: Json): string {
  const bytes = toBinary(schema, create(schema, example as MessageInitShape<typeof schema>));
  const file = `${schema.file.name}.proto`;
  const header = op.tag === 'internal' ? ` -H '${INTERNAL_KEY_HEADER}: <INTERNAL_API_KEY>'` : needsToken(op) ? ` -H 'authorization: Bearer <ACCESS_TOKEN>'` : '';
  const decode = op.response
    ? ` \\\n  | npx protoc -I proto --decode=${op.response.typeName} ${op.response.file.name}.proto`
    : '';
  return [
    `**요청 예시** \`${schema.typeName} { ${textFormat(schema, example)} }\``,
    '',
    `바이너리(hex, ${bytes.length} bytes): \`${hex(bytes) || '(빈 본문)'}\``,
    '',
    '```sh',
    `echo '${textFormat(schema, example)}' \\`,
    `  | npx protoc -I proto --encode=${schema.typeName} ${file} \\`,
    `  | curl -sS --data-binary @- -H 'content-type: ${PROTOBUF_CONTENT_TYPE}'${header} http://localhost:${op.tag === 'internal' ? 3001 : 3000}${op.path}${decode}`,
    '```',
  ].join('\n');
}

// ---- 문서 ----

const ERROR_TEXT: Record<number, string> = {
  400: 'Bad Request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not Found',
  409: 'Conflict',
  503: 'Service Unavailable',
  429: 'Too Many Requests',
};

const protobufContent = (d: DescMessage) => ({ [PROTOBUF_CONTENT_TYPE]: { schema: ref(d.typeName) } });

const API_DESCRIPTION = `
N3 메인 서버 API (개발용 문서).

### 형식
- 모든 요청·응답 본문은 **\`${PROTOBUF_CONTENT_TYPE}\`** (protobuf 바이너리)입니다. JSON 이 아닙니다.
- 아래 스키마는 \`.proto\` 메시지 구조를 보여 주기 위한 것이며, 필드명은 \`.proto\` 의 필드명, \`field N\` 은 필드 번호입니다.
  enum 은 바이너리에서 숫자로 전송됩니다.
- 실패 응답은 HTTP 상태 코드와 함께 \`n3.v1.ErrorResponse\` 를 돌려줍니다. 204 는 본문이 없습니다.
- 요청 본문이 올바른 protobuf 가 아니거나, 문자열이 256자·목록이 32개를 넘으면 400 입니다. 본문은 8KB 까지이며 넘으면 413 입니다.

### Swagger UI 제약
Swagger UI 는 protobuf 바이너리 본문을 만들 수 없어 **POST 는 Try it out 을 막아 두었습니다** (GET 만 실행 가능, 응답도 바이너리로 표시).
POST 는 각 API 설명의 바이너리 예시를 쓰세요. \`npx protoc\` 는 이 저장소의 devDependency 이며 저장소 루트에서 실행합니다.

### 인증
방·초대 API(\`/rooms*\`, \`/invites*\`)는 \`Authorization: Bearer <access_token>\` 헤더가 필요합니다. 토큰은 \`/auth/login\` 응답으로 받습니다.
요청한 사람은 토큰으로 정해지며, 요청 본문에는 아이디를 넣지 않습니다. 본문이 없는 POST 도 있습니다 (스키마에 요청 본문이 없는 API).

### 내부 API
\`/internal/*\` 는 전투 동기화 서버 전용이며 \`${INTERNAL_KEY_HEADER}\` 헤더가 필요합니다 (서버의 \`INTERNAL_API_KEY\` 와 같은 값).
내부 API 는 **공개 포트(3000)가 아닌 내부 포트(\`INTERNAL_PORT\`, 기본 3001)** 에서만 열립니다. 공개 포트로 부르면 404 입니다.
Docker 에서는 내부 포트를 외부에 열지 않고 같은 네트워크의 전투 서버만 부릅니다.
`.trim();

export function buildOpenApiDocument(): StaticDocumentSpec['document'] {
  const paths: Record<string, Json> = {};
  const messages: DescMessage[] = [ErrorResponseSchema];

  for (const op of OPERATIONS) {
    const responses: Record<string, Json> = op.response
      ? { 200: { description: `OK: \`${op.response.typeName}\``, content: protobufContent(op.response) } }
      : { 204: { description: 'No Content (응답 본문 없음)' } };
    for (const [code, reason] of Object.entries(op.errors)) {
      responses[code] = {
        description: `${ERROR_TEXT[Number(code)]}: ${reason}`,
        content: protobufContent(ErrorResponseSchema),
      };
    }

    const description = [op.description, op.request && requestExample(op, op.request.schema, op.request.example)]
      .filter(Boolean)
      .join('\n\n');

    paths[op.path] = {
      ...paths[op.path],
      [op.method]: {
        tags: [op.tag],
        summary: op.summary,
        ...(description && { description }),
        ...(op.request && {
          requestBody: {
            required: true,
            description: `\`${op.request.schema.typeName}\` 바이너리`,
            content: protobufContent(op.request.schema),
          },
        }),
        ...(op.tag === 'internal' && { security: [{ internalKey: [] }] }),
        ...(needsToken(op) && { security: [{ accessToken: [] }] }),
        responses,
      },
    };
    if (op.request) messages.push(op.request.schema);
    if (op.response) messages.push(op.response);
  }

  // 스키마를 디스크립터에서 동적으로 만들기 때문에 openapi-types 의 세부 타입 대신 문서 전체를 캐스팅한다
  return {
    openapi: '3.0.3',
    info: { title: 'N3 Server API', version: '0.1.0', description: API_DESCRIPTION },
    tags: [
      { name: 'health', description: '상태 확인' },
      { name: 'auth', description: '회원가입, 로그인' },
      { name: 'rooms', description: '커스텀 룸 (2인). Bearer 토큰 필요' },
      { name: 'invites', description: '초대 매칭. Bearer 토큰 필요' },
      { name: 'internal', description: `전투 동기화 서버 전용. 내부 포트(기본 3001)에서만 열림. \`${INTERNAL_KEY_HEADER}\` 헤더 필요` },
    ],
    paths,
    components: {
      schemas: buildSchemas(messages),
      securitySchemes: {
        accessToken: {
          type: 'http',
          scheme: 'bearer',
          description: '/auth/login 응답의 access_token. 방·초대 API 전용',
        },
        internalKey: {
          type: 'apiKey',
          in: 'header',
          name: INTERNAL_KEY_HEADER,
          description: '전투 동기화 서버와 공유하는 내부 API 키 (서버 환경 변수 INTERNAL_API_KEY)',
        },
      },
    },
  } as unknown as StaticDocumentSpec['document'];
}
