# N3 Server

N3 게임의 **접속 + 매치메이킹 서버**입니다. TypeScript와 MongoDB로 만들고, HTTP로 통신합니다.
실시간 전투 동기화는 이 서버가 하지 않고, 별도의 Mirror 동기화 서버가 맡습니다.

> 처음 받았다면 **[docs/SETUP.md](docs/SETUP.md)** 를 따라 세팅하세요.

## 전체 구조

N3는 두 저장소에서 세 프로그램을 만듭니다. 두 저장소는 **같은 상위 폴더 아래**에 둡니다.

```text
N3_project/             ← 공통 상위 폴더
├─ N3_Server/           ← 이 저장소: 메인 서버 (TypeScript, HTTP)
└─ GRAFTWAKE/           ← Unity 프로젝트: 클라이언트 + 전투 동기화 서버 (C#, Mirror)
```

- 클라이언트와 전투 서버는 GRAFTWAKE 한 프로젝트에서 따로 빌드합니다 (클라이언트: Windows, 전투 서버: Linux Dedicated Server → Docker).
- 프로젝트 전체 구조 그림은 [N3 전체 구조](docs/ARCHITECTURE.md)를 봅니다.
- 코드 경계, 접속 설정, 연결 흐름은 [전투 서버·클라이언트 설계](docs/BATTLE_SERVER_DESIGN.md)를 봅니다.
- 방 시작 때 맵·시드·참가자를 전투 서버로 보내는 방식과 이유, 테스트 방법은 [맵 데이터 전투 서버 전달](docs/BATTLE_SETUP_PUSH.md)을 봅니다.
- 실제 클라이언트로 확인한 결과, 성공·실패 로그, 로그 시간(KST)·3일 보관은 [전투 정보 전달 확인·로그](docs/BATTLE_SETUP_E2E_AND_LOGS.md)를 봅니다.
- 대기방·전투방이 언제 정리되는지(생존 신호 presence, 준비 중 10초 / 전투 중 60초), 배포 순서, 주의점은 [생존 신호](docs/BATTLE_PRESENCE.md)를 봅니다.
- 전투 서버로 보내는 플레이어·몬스터 정의(`player_info`, `monster_info`)와 읽는 법은 [플레이어·몬스터 정의 전달](docs/BATTLE_PLAYER_MONSTER_INFO.md)을 봅니다.
- 맵을 스테이지(씬) 단위로 나눠 보내는 방식(`stage_01_01` ~ `stage_boss`)은 [스테이지별 맵 전달](docs/BATTLE_STAGE_MAPS.md)을 봅니다.
- 1-1부터 2-3까지 실제 서버로 플레이한 결과와 발견한 이슈는 [전체 플레이 테스트 결과](docs/BATTLE_STAGE2_PLAYTEST.md)를 봅니다.
- Protobuf 공용 정의는 지금은 이 저장소 `proto/`에 있습니다. 필요해지면 별도 저장소 `N3_Protocol`로 분리합니다.

세 프로그램은 **각각 독립적으로** 실행되고, 정해진 API로만 통신합니다.

| 프로젝트 | 역할 | 통신 |
| --- | --- | --- |
| N3_Server (메인 서버) | 접속, 방/초대 매칭, **랜덤 시드 생성**, 맵 생성, 전투 결과 저장 | HTTP + Protobuf |
| 전투 동기화 서버 (GRAFTWAKE 서버 빌드) | **전투 계산 전부** (서버 권한), 실시간 상태 동기화, 결과 보고 | Mirror (클라이언트) / HTTP 내부 API (메인 서버) |
| 클라이언트 (GRAFTWAKE 클라이언트 빌드) | 입력 전송, 받은 상태 표시 (전투 계산 안 함) | 위 두 서버에 접속 |

### 서버 구조의 핵심

```text
 클라이언트               N3_Server                전투 서버                 MongoDB
     │ ① 방 만들기·입장·준비 ▶│                          │                       │
     │◀ ② Room(state, can_start)                        │                       │
     │ ③ 방장 /rooms/start ─▶│ 시드 생성 → 맵 확정 (1회) │                       │
     │                        │ ④ BattleSetup 밀어 넣기 ▶│ POST /battles/setup    │
     │                        │   (참가자·방 번호·시드·   │ sha256 확인 → 방 준비  │
     │                        │    맵 바이트 + sha256)    │                       │
     │                        │◀ ⑤ BattleSetupAck(같은 sha256)                    │
     │◀ ⑥ Room: STARTED (맵 없음)   ※ ack 가 맞을 때만. 실패하면 503, 방은 WAITING│
     │ ⑦ 입장권 받아 접속 (Mirror) ────────────────────▶│                       │
     │◀──────────────────────── ⑧ 맵(같은 바이트+sha256) + 전투 상태 (Mirror)    │
     │                        │                 전투 계산·동기화                  │
     │                        │◀ ⑨ /internal/battles/result                      │
     │                        │ ⑩ 결과 저장 ──────────────────────────────────▶│
```

1. **시드는 메인 서버가 방 시작 때 한 번 만들고 전투 서버에만 준다.** 전투 서버는 이 시드로 판 안의 무작위 요소(스폰 종류 뽑기 등)를 정한다 (`BattleRoom.Random`). 클라이언트에는 주지 않는다.
2. **맵은 메인 서버가 방 시작 때 한 번만 정하고, 전투 서버를 거쳐서만 클라이언트에 간다.** 시작할 때 첫 스테이지의 맵 전부를, 씬이 바뀔 때 다음 스테이지의 맵 전부를 전투 서버에 준다. 메인 서버 → 전투 서버(`BattleSetup.map_data`) → 클라이언트(`BattleStart.map_data`)로 **같은 바이트**가 가고, 받는 쪽마다 `sha256`으로 확인한다. 클라이언트용 `Room`에는 맵이 없다.
   - 아무도 시드로 맵을 다시 만들지 않는다 (언어(C#/TS)마다 난수 구현이 달라 맵이 어긋날 수 있음). 맵은 항상 바이트로 전달한다.
3. **전투 계산은 전투 동기화 서버만 한다.** 결과를 동기화하므로 클라이언트와 난수를 맞출 필요가 없다. 클라이언트는 입력을 보내고 상태를 받아 그린다.
4. **서버 사이 통신은 내부 API로만 한다** (`x-internal-key` 인증, 외부에 열지 않는 포트). 방 시작 때 메인 서버가 전투 서버(`BATTLE_SERVER_URL`, 기본 `http://battle:7780`)로 전투 정보를 밀어 넣고, 전투 서버는 결과를 메인 서버로 보고한다.
   전투 서버가 모르는 방으로 입장이 오면(전투 서버 재시작 등) 메인 서버 `/internal/battles/setup`에서 같은 정보를 가져온다 (예비 경로).
5. **최종 결과의 저장은 메인 서버가 한다.** 전투 서버는 결과를 보고만 하고 DB를 직접 다루지 않는다.

### 데이터 포맷: Protobuf 기반, JSON은 데이터 관리용

**모든 데이터의 기반은 Protobuf**입니다. 데이터 구조는 `.proto`에 정의하고, JSON은 콘텐츠 작업(맵·데이터 테이블 제작과 편집)처럼 사람이 직접 보고 고치는 곳에서만 씁니다.

| 구분 | 포맷 | 예 |
| --- | --- | --- |
| 데이터 구조 정의 | **Protobuf** (`.proto`) | `MapDefinition`, `Room`, `BattleSetup` 등 |
| 통신 패킷 | **Protobuf 바이너리** | 클라이언트 ↔ 메인 서버 HTTP, 전투 서버 ↔ 메인 서버 내부 API |
| 콘텐츠 작업·데이터 관리 | **JSON** (Protobuf 표준 JSON 매핑) | 맵 정보, 게임 데이터 테이블, 설정 파일, MongoDB 저장 |

- JSON 데이터는 별도 타입을 따로 만들지 않고 `.proto` 메시지의 JSON 형태로 둡니다. 읽을 때는 그 메시지로 바로 바꿉니다 (TS: `@bufbuild/protobuf`의 `fromJson`/`toJson`, C#: `Google.Protobuf`의 `JsonParser`/`JsonFormatter`).
- 예: 맵 정보는 `MapDefinition`으로 정의하고, 기획 파일(`content/n3.v1.MapDefinition/*.json`)은 JSON으로 관리하며, 전투 서버로는 `BattleSetup.map_data` 바이너리로 보냅니다.
- 통신 본문을 JSON으로 보내지 않습니다.

클라이언트와 서버 사이의 **모든 패킷은 Protobuf**를 사용합니다.

- `.proto` 정의는 **이 저장소의 [proto/](proto/) 폴더가 원본**입니다.
- 이 저장소에서 TypeScript 코드(서버용)와 C# 코드(Unity 클라이언트·Mirror 서버용)를 함께 생성합니다.
- HTTP 요청과 응답의 본문은 `Content-Type: application/x-protobuf` 바이너리입니다.
- 나중에 필요하면 `proto/`와 코드 생성 설정(`buf.yaml`, `buf.gen.yaml`, `scripts/gen-proto.mjs`)을 별도 프로젝트 `N3_Protocol`로 옮겨 공용 라이브러리로 운영할 수 있습니다.

## 기술 스택

| 구분 | 버전 |
| --- | --- |
| Node.js | 26.14.0 (LTS) |
| TypeScript | 7.0.2 |
| Fastify (HTTP 서버) | 5.12.8 |
| @fastify/swagger / @fastify/swagger-ui (API 문서) | 9.9.5 / 6.1.5 |
| MongoDB Server | 8.3.17 |
| mongodb (드라이버) | 7.9.1 |
| @bufbuild/protobuf (TS Protobuf 런타임) | 2.17.0 |
| buf (TS 코드 생성, 린트) | 1.75.0 |
| protoc (C# 코드 생성) | 36.2 |
| Docker / Docker Compose | 로컬 Docker 실행 및 클라우드 배포 |

패키지 버전은 정확한 버전으로 고정되어 있습니다(`.npmrc`의 `save-exact=true`).

## 실행 환경

| 환경 | 용도 | 사용 파일 |
| --- | --- | --- |
| 로컬 환경 | 코드 작성·디버깅 (자동 재시작) | `.env` |
| 로컬 Docker | 배포와 같은 형태로 내 PC에서 실행 | `docker-compose.yml` |
| 클라우드 Docker 배포 | 실제 서비스 서버 | `docker-compose.prod.yml`, `docker-compose.battle.prod.yml`, `.env.production` ([개별 배포](docs/DEPLOYMENT.md)) |

환경별 세팅과 실행 방법은 [docs/SETUP.md](docs/SETUP.md)에 있습니다.

## 스크립트

| 명령 | 설명 |
| --- | --- |
| `npm run dev` | 로컬 개발 실행 (파일 변경 시 자동 재시작) |
| `npm run build` | `src/`를 `dist/`로 컴파일 |
| `npm start` | 빌드된 `dist/index.js` 실행 |
| `npm test` | 테스트 실행 (로컬 MongoDB `MONGO_URI`에 임시 DB를 만들고 끝나면 삭제) |
| `npm run proto` | `.proto`로 TS 코드(`src/generated/`)와 C# 코드(`generated/csharp/`) 생성 |
| `npm run proto:ts` | TS 코드만 생성 (Docker 빌드에서 사용) |
| `npm run proto:client` | C# 생성 코드를 `../GRAFTWAKE`(Unity)로 복사 (`npm run proto` 다음에 실행) |
| `npm run docker:battle` | 메인 서버·MongoDB·전투 서버를 로컬 Docker에 띄움 (GRAFTWAKE 서버 빌드 필요, [설계 7.2](docs/BATTLE_SERVER_DESIGN.md#72-로컬-docker-테스트-2026-12-07-구현)) |
| `npm run docker:battle:pull` | CI가 만든 전투 서버 이미지(`.env`의 `BATTLE_IMAGE`)를 받아 로컬 Docker에 띄움 (Unity 불필요) |
| `npm run dev:room` | 개발용: 두 플레이어(p1, p2)로 시작된 방을 만들고 `room_id` 출력 (전투 서버 접속 테스트용) |
| `npm run docs:openapi` | API 명세를 `docs/openapi.json`으로 내보냄 (Swagger 공유용, API·`.proto` 변경 후 실행) |
| `npm run content:check` | 기획 콘텐츠(`content/*.json`) 검사. 서버 시작 때와 같은 검사 ([content/README.md](content/README.md)) |

## HTTP API

### API 문서 (Swagger UI)

- 개발 서버(`npm run dev`, 로컬 Docker)에서 <http://localhost:3000/docs> 로 엽니다. OpenAPI JSON 은 `/docs/json`.
- 운영(`NODE_ENV=production`)에서는 기본으로 꺼져 있습니다. `DOCS_ENABLED=true/false`로 바꿀 수 있습니다.
- **공유하기**
  - 같은 사무실: 개발자 PC의 로컬 Docker가 켜져 있으면 <http://192.168.1.34:3000/docs> (team 접속 설정과 같은 주소).
  - 서버 없이: 저장소의 [docs/openapi.json](docs/openapi.json)을 <https://editor.swagger.io> 에서 **File > Import file**로 엽니다.
    API나 `.proto`를 바꾸면 `npm run docs:openapi`로 다시 만들어 같이 커밋합니다. 파일이 오래되면 `npm test`가 실패합니다.
- 문서는 [src/http/openapi.ts](src/http/openapi.ts)에서 만듭니다. 메시지 스키마는 `.proto`에서 생성된 디스크립터로 자동으로 만들고, 경로별 상태 코드·설명만 직접 관리합니다. 라우트를 추가하면 여기도 추가해야 하며, 빠지면 `npm test`가 실패합니다.
- 라우트는 `protoRoute(app, { path, request, response }, handler)`([src/http/protobuf.ts](src/http/protobuf.ts))로 등록합니다. 본문 디코딩·검사와 응답 인코딩은 여기서 하고, 핸들러는 디코딩된 요청을 받아 응답 값만 돌려줍니다. `response`가 없으면 204, 다른 상태로 끝내려면 `HttpError`(또는 `MatchError`)를 던집니다.
- 본문이 protobuf 바이너리라서 Swagger UI 의 **Try it out 은 GET 만** 됩니다. POST 는 각 API 설명에 있는 바이너리(hex) 예시나 아래 명령을 저장소 루트에서 실행합니다.

```bash
echo 'room_id: "ROOM_ID"' \
  | npx protoc -I proto --encode=n3.v1.JoinRoomRequest n3/v1/room.proto \
  | curl -sS --data-binary @- -H 'content-type: application/x-protobuf' -H 'authorization: Bearer <ACCESS_TOKEN>' http://localhost:3000/rooms/join \
  | npx protoc -I proto --decode=n3.v1.Room n3/v1/room.proto
```

`npx protoc`는 이 저장소의 `@protobuf-ts/protoc`를 씁니다. 저장소 밖에서 실행하면 npm 의 다른 `protoc` 패키지를 내려받으므로 반드시 루트에서 실행합니다.

### 목록

| 메서드 | 경로 | 요청 → 응답 (`n3.v1.*`) | 설명 |
| --- | --- | --- | --- |
| GET | `/health` | → `HealthResponse` | 서버 상태 확인 |
| POST | `/auth/register` | `RegisterRequest` → `RegisterResponse` | 회원가입. 항상 200, `error`: 0 성공 / 1 이미 있는 아이디 / 2 아이디 형식 틀림 / 3 비밀번호 형식 틀림 |
| POST | `/auth/login` | `LoginRequest` → `LoginResponse` | 로그인. 항상 200, `error`: 0 성공 / 1 없는 아이디 / 2 비밀번호 틀림. 성공하면 `access_token` |
| GET | `/rooms` | → `RoomList` | 입장 가능한 방 목록 (방 번호 순) |
| POST | `/rooms/create` | `CreateRoomRequest`(생략 가능) → `Room` | 방 만들기 (만든 사람이 방장). 제목은 최대 20자, 넘으면 400. 방 번호는 비어 있는 가장 작은 번호 |
| POST | `/rooms/join` | `JoinRoomRequest` → `Room` | 방 입장 |
| POST | `/rooms/ready` | `SetReadyRequest` → `Room` | 입장 유저의 준비 / 준비 취소. 상태만 바꾸며 시작하지 않음. 방장이 보내면 400 |
| POST | `/rooms/start` | (본문 없음) → `Room` | 방장 전용 게임 시작. 방장 아님 403, 정원 미달·입장 유저 미준비 409. 이미 시작된 방이면 그 방을 그대로 반환 |
| POST | `/rooms/mine` | (본문 없음) → `Room` | 내 방 상태 (폴링용) |
| POST | `/rooms/leave` | (본문 없음) → 204 | 방 나가기. 방장이 나가면 방 삭제 |
| POST | `/rooms/battle-ticket` | (본문 없음) → `BattleTicket` | 전투 서버 입장권 (시작된 방의 참가자만, 1회용 60초). 전투 서버에 접속할 때마다 새로 받음. 시작 전 409 |
| POST | `/invites` | `InviteRequest` → `Invite` | 초대 보내기 (30초 후 만료) |
| POST | `/invites/list` | (본문 없음) → `InviteList` | 받은 초대 목록 (폴링용) |
| POST | `/invites/accept` | `AcceptInviteRequest` → `Room` | 초대 수락. 두 사람의 방이 만들어지고 바로 시작 |

- 실패하면 `n3.v1.ErrorResponse`를 HTTP 상태 코드(400 / 401 / 403 / 404 / 409 / 413 / 429)와 함께 돌려줍니다.
- 요청 본문은 8KB까지(넘으면 413), 문자열 256자·목록 32개까지(넘거나 protobuf가 아니면 400)입니다.
- 로그인은 IP당 분당 30번·아이디당 분당 10번, 가입은 IP당 분당 10번까지입니다 (넘으면 429). 서버 1대 메모리 기준입니다.
- `/rooms*`, `/invites*`는 헤더 `Authorization: Bearer <access_token>`이 필요합니다 (없거나 틀리면 401). 요청한 사람은 토큰으로 정하며 본문에 아이디를 넣지 않습니다.
- 토큰은 `/auth/login`에 성공할 때마다 새로 발급되고, 그 아이디의 이전 토큰은 무효가 됩니다 (12시간 후 만료). 서버(MongoDB `sessions`)에는 해시만 저장합니다. 클라이언트는 저장하지 않고 접속할 때마다 로그인해 받습니다.

### 매칭 흐름

- **방 매칭**: A(방장) `/rooms/create` → B `/rooms` 에서 고른 방에 `/rooms/join` (미준비 상태로 입장) → B `/rooms/ready` (방은 `WAITING` 유지, `can_start = true`) → A `/rooms/start` → 서버가 방장 권한·`WAITING`·2인 정원·B 준비를 다시 확인한 뒤 `ROOM_STATE_STARTED`로 바꾸고 맵 확정 (맵은 응답에 없음)
  - B가 준비를 취소하거나 나가면 `can_start = false`로 돌아갑니다. 다시 들어오면 미준비 상태입니다.
  - 시작 요청이 중복되어도 시드·맵은 처음 한 번만 만들어집니다.
- **초대 매칭**: A `/invites` → B `/invites/list` 로 확인 → B `/invites/accept` → 바로 `ROOM_STATE_STARTED`
- **Unity 시작 버튼**: 방장 화면에서만 표시하고, 응답받은 `Room`의 `can_start`로 활성/비활성을 정합니다 (`/rooms/mine` 폴링, `/rooms/ready`·`/rooms/join` 응답 모두 동일). 클라이언트에서 조건을 따로 계산하지 않습니다. 버튼을 누르면 `/rooms/start`를 보내고, 409가 오면 (그 사이 준비 취소·퇴장) `/rooms/mine`으로 다시 갱신합니다. 응답 또는 폴링에서 `state == ROOM_STATE_STARTED`가 되면 양쪽 모두 `room_id`로 전투 서버에 접속하고, 맵은 전투 서버에서 받습니다.
- 클라이언트는 방에서 1~3초마다 `/rooms/mine` 생존 신호를 보냅니다. 룸 생존 신호가 10초 이상 없으면 서버가 정리합니다. 주기적으로 전부 훑지 않고, 가장 빠른 만료 시각에만 타이머가 깨어 검사합니다. 방장이 끊기면 방을 삭제하고, 참가자가 끊기면 해당 참가자만 퇴장시킵니다. 로비의 방 목록 조회는 룸 생존 신호가 아닙니다. 시작된 전투 방은 기존 전투 종료·만료 정책을 유지합니다.
- 방, 초대는 서버 메모리에 있습니다 (서버 1대 기준). 재시작하면 대기 중인 방과 초대는 사라지고, **시작된 방은 MongoDB `started_rooms`에서 되살아납니다** (전투 결과 보고가 끊기지 않게).

### 내부 API (전투 동기화 서버 전용)

공개 포트(3000)가 아닌 **내부 포트(`INTERNAL_PORT`, 기본 3001)**에만 열립니다. Docker에서는 이 포트를 외부에 열지 않아 같은 네트워크의 전투 서버만 부를 수 있습니다.
헤더 `x-internal-key`에 `INTERNAL_API_KEY` 값을 넣어야 합니다. 없거나 틀리면 401.

| 메서드 | 경로 | 요청 → 응답 (`n3.v1.*`) | 설명 |
| --- | --- | --- | --- |
| POST | `/internal/battles/setup` | `BattleSetupRequest` → `BattleSetup` | 예비 경로: 밀어 넣기를 받지 못한 방의 전투 정보 다시 받기 (밀어 넣기와 같은 내용) |
| POST | `/internal/battles/presence` | `BattlePresence` → 204 | 전투 서버가 준비·진행 상태와 생존 신호를 방별로 보고 |
| POST | `/internal/battles/result` | `BattleResult` → 204 | 전투 결과 보고. MongoDB `battle_results`에 저장하고 방을 정리 |

- 반대 방향(메인 서버 → 전투 서버)은 전투 서버의 `POST /battles/setup`(`BattleSetup` → `BattleSetupAck`)입니다. 흐름·응답별 처리·테스트 방법은 [docs/BATTLE_SETUP_PUSH.md](docs/BATTLE_SETUP_PUSH.md).
- 전투 담당자는 `BattlePresence { room_id, phase }`를 방별로 1~3초마다 전송합니다. `phase=1(PREPARED)`은 준비 완료, `phase=2(RUNNING)`은 실제 게임 진행이며 준비 ACK만으로 RUNNING으로 처리하지 않습니다. 종료·전원 이탈 등은 기존 result/abort로 보고합니다.
- 첫 presence 수신부터 메인 서버의 감시가 활성화됩니다(준비 중 10초, 전투 중 60초). 클라이언트의 방 조회·입장권 요청은 이 시간을 갱신하지 않습니다. 늦은 PREPARED는 RUNNING을 되돌리지 않으며, 이미 만료된 방은 404로 거절합니다. 기존 송신부와의 호환을 위해 한 번도 보고하지 않은 방은 기존 1시간 정책을 유지합니다. 메인 서버 재시작 후에도 첫 보고부터 감시를 재개합니다.
- 상태 보고가 준비 중 10초, 전투 중 60초 이상 끊기면 전적을 생성하지 않고 방·계정 연결을 제거하고 저장 사본도 삭제 요청합니다. DB 삭제 실패는 로그를 남기며 저장소 TTL이 최종 정리합니다.
- GRAFTWAKE 전투 서버의 송신부가 연결되어 있습니다. 방 생성 후 대기·로딩 상태에서는 PREPARED, 모두 준비되어 InBattle에 진입하면 RUNNING을 전송합니다. 방별 중복 없이 2초 간격·요청당 1초 제한이며, 상태 전환은 다음 서버 Update에서 즉시 보냅니다. 종료된 방은 송신을 중단하고, 404는 로컬 전투방 종료로 처리합니다. 준비 ACK 전후의 409 및 일시적인 오류는 다음 주기에 재시도합니다.
- 시드와 맵 ID는 `battle_results`에도 저장됩니다 (버그 재현 시 같은 판을 다시 만들기 위함).
- 결과 보고가 실패(5xx)하면 방이 남아 있으므로 다시 보내면 됩니다.
- 결과는 방마다 한 건만 저장됩니다(`_id` = `room_id`). 이미 저장된 방에 **같은 결과**(승자 집합이 같음, 순서 무관)를 다시 보내면 204, **다른 결과**를 보내면 409.
- 시작된 방도 저장된 결과도 없으면 404.
- 시작 후 1시간 안에 결과가 오지 않으면 방을 지웁니다 (`started_rooms`는 TTL 인덱스로 자동 삭제).

## 폴더 구조

```text
N3_Server/
├─ proto/                   # Protobuf 정의 원본 (모든 프로젝트 공용)
│  └─ n3/v1/
│     ├─ common.proto       # 공통 에러, 헬스 체크
│     ├─ build.proto        # Unity 빌드 설정: 빌드 정보, 클라이언트 접속 설정 (통신 패킷 아님)
│     ├─ map.proto          # 맵 정보 (메인 서버 → 전투 서버. 형식은 기획 후 확정)
│     ├─ auth.proto         # 클라이언트용: 회원가입, 로그인
│     ├─ room.proto         # 클라이언트용: 방, 초대
│     ├─ battle.proto       # 클라이언트 ↔ 전투 서버: 입장, 전투 시작·종료
│     └─ internal.proto     # 전투 서버용: 전투 준비 정보(참가자, 맵), 전투 결과
├─ src/
│  ├─ index.ts              # 진입점: MongoDB 연결, HTTP 서버 시작, 종료 처리
│  ├─ config/               # 환경 변수 로드
│  ├─ content/store.ts      # 기획 콘텐츠(JSON) 읽기·검사 (서버 시작 시 1회)
│  ├─ db/                   # MongoDB 연결
│  ├─ http/
│  │  ├─ server.ts          # Fastify 서버, 에러 응답
│  │  ├─ protobuf.ts        # Protobuf 요청/응답 처리
│  │  ├─ openapi.ts         # /docs 용 OpenAPI 문서 (개발용)
│  │  └─ routes/
│  │     ├─ health.ts       # GET /health
│  │     ├─ auth.ts         # 회원가입, 로그인
│  │     ├─ rooms.ts        # 클라이언트용 방 / 초대 API
│  │     └─ internal.ts     # 전투 서버용 내부 API (x-internal-key 인증)
│  ├─ matchmaking/
│  │  ├─ rooms.ts           # 방 / 초대 / 접속 상태 관리, 방 시작 시 시드·맵 생성 (메모리)
│  │  ├─ map.ts             # 이번 판의 맵 확정, 스테이지(씬)별로 묶기
│  │  ├─ startedRooms.ts    # 시작된 방 저장·복구 (MongoDB started_rooms, 재시작 대비)
│  │  └─ battleResults.ts   # 전투 결과 저장 (MongoDB battle_results)
│  ├─ session/
│  │  ├─ users.ts           # 회원가입·로그인 검사 (MongoDB users: 아이디, 비밀번호 해시)
│  │  └─ password.ts        # 비밀번호 scrypt 해시
│  └─ generated/            # Protobuf TS 코드 (자동 생성, Git 제외)
├─ generated/csharp/        # Protobuf C# 코드 (자동 생성, Git 제외)
├─ content/                 # 기획 콘텐츠 JSON (<메시지 전체 이름>/<이름>.json). 매칭 성공 시 가공해 전투 서버로 전달
├─ scripts/gen-proto.mjs    # TS + C# 코드 생성 스크립트
├─ docs/SETUP.md            # 처음 받은 뒤 세팅 문서
├─ Dockerfile
├─ docker-compose.yml       # 로컬 Docker
├─ docker-compose.prod.yml  # 클라우드 배포: 메인 서버 + MongoDB (GHCR 이미지)
├─ docker-compose.battle.prod.yml # 클라우드 배포: 전투 서버 (같은 VM 또는 다른 VM)
├─ .github/workflows/       # CI: 테스트 → 메인 서버 이미지 GHCR 업로드
├─ buf.yaml / buf.gen.yaml  # Protobuf 린트·TS 생성 설정
├─ .env.example / .env.production.example
└─ package.json / tsconfig.json / .nvmrc / .npmrc
```
