# N3 Server

N3 게임의 **접속 + 매치메이킹 서버**입니다. TypeScript와 MongoDB로 만들고, HTTP로 통신합니다.
실시간 전투 동기화는 이 서버가 하지 않고, 별도의 Mirror 동기화 서버가 맡습니다.

> 처음 받았다면 **[docs/SETUP.md](docs/SETUP.md)** 를 따라 세팅하세요.

## 전체 구조

N3는 세 개의 프로젝트로 구성됩니다. 모든 프로젝트는 **같은 상위 폴더 아래**에 둡니다.

```text
N3/                     ← 공통 상위 폴더
├─ N3_Server/           ← 이 저장소: 접속·매칭 서버 (TypeScript, HTTP)
├─ N3_Client/           ← Unity 클라이언트 (예정)
├─ N3_BattleServer/     ← 전투 동기화 서버 (C#, Unity Mirror) (예정)
└─ N3_Protocol/         ← Protobuf 공용 라이브러리 (필요해지면 분리)
```

| 프로젝트 | 역할 | 통신 |
| --- | --- | --- |
| N3_Server | 로그인·접속, 매칭 대기열, 매칭 결과로 전투 서버 배정 | HTTP + Protobuf |
| N3_BattleServer | 전투, 유저 행동, 전투 과정·결과 실시간 동기화 | Mirror + Protobuf |
| N3_Client | 게임 클라이언트 | 위 두 서버에 접속 |

### 접속 흐름

```text
1. Client ──HTTP──▶ N3_Server        접속 / 로그인
2. Client ──HTTP──▶ N3_Server        매칭 요청
3. N3_Server                         매칭 성사 → 전투 서버 배정
4. Client ◀─HTTP── N3_Server         전투 서버 주소 + 입장 정보 전달
5. Client ──Mirror─▶ N3_BattleServer 전투 접속 및 실시간 동기화
```

### 데이터 포맷: Google Protocol Buffers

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
| 클라우드 Docker 배포 | 실제 서비스 서버 | `docker-compose.prod.yml`, `.env.production` |

환경별 세팅과 실행 방법은 [docs/SETUP.md](docs/SETUP.md)에 있습니다.

## 스크립트

| 명령 | 설명 |
| --- | --- |
| `npm run dev` | 로컬 개발 실행 (파일 변경 시 자동 재시작) |
| `npm run build` | `src/`를 `dist/`로 컴파일 |
| `npm start` | 빌드된 `dist/index.js` 실행 |
| `npm run proto` | `.proto`로 TS 코드(`src/generated/`)와 C# 코드(`generated/csharp/`) 생성 |
| `npm run proto:ts` | TS 코드만 생성 (Docker 빌드에서 사용) |

## HTTP API

| 메서드 | 경로 | 응답 메시지 | 설명 |
| --- | --- | --- | --- |
| GET | `/health` | `n3.v1.HealthResponse` | 서버 상태 확인 |

- 실패하면 `n3.v1.ErrorResponse`를 HTTP 상태 코드와 함께 돌려줍니다.
- 접속·매칭 API는 추가 예정입니다.

## 폴더 구조

```text
N3_Server/
├─ proto/                   # Protobuf 정의 원본 (모든 프로젝트 공용)
│  └─ n3/v1/common.proto
├─ src/
│  ├─ index.ts              # 진입점: MongoDB 연결, HTTP 서버 시작, 종료 처리
│  ├─ config/               # 환경 변수 로드
│  ├─ db/                   # MongoDB 연결
│  ├─ http/                 # Fastify 서버, Protobuf 요청/응답 처리, 라우트
│  ├─ session/              # 접속·인증 (예정)
│  ├─ matchmaking/          # 매치메이킹 (예정)
│  └─ generated/            # Protobuf TS 코드 (자동 생성, Git 제외)
├─ generated/csharp/        # Protobuf C# 코드 (자동 생성, Git 제외)
├─ scripts/gen-proto.mjs    # TS + C# 코드 생성 스크립트
├─ docs/SETUP.md            # 처음 받은 뒤 세팅 문서
├─ Dockerfile
├─ docker-compose.yml       # 로컬 Docker
├─ docker-compose.prod.yml  # 클라우드 배포
├─ buf.yaml / buf.gen.yaml  # Protobuf 린트·TS 생성 설정
├─ .env.example / .env.production.example
└─ package.json / tsconfig.json / .nvmrc / .npmrc
```
