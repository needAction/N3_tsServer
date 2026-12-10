# N3_Server 세팅 가이드

Git에서 이 저장소를 처음 받은 뒤 개발할 수 있는 상태가 될 때까지의 순서입니다.

## 0. 폴더 규칙: 모든 프로젝트는 같은 상위 폴더 아래에 둔다

N3는 여러 저장소로 나뉘어 있습니다. **모든 프로젝트를 하나의 공통 상위 폴더 아래에 나란히** 받아 둡니다.
프로젝트끼리 상대 경로(`../GRAFTWAKE` 등)로 서로를 참조하므로, 이 규칙을 지키지 않으면 Protobuf C# 코드 배포 같은 작업이 동작하지 않습니다.

```text
<아무 위치>/N3_project/    ← 공통 상위 폴더
├─ N3_Server/              ← 이 저장소
└─ GRAFTWAKE/              ← Unity 클라이언트 + Mirror 전투 동기화 서버 (같은 프로젝트에서 따로 빌드)
```

- 상위 폴더 위치는 자유입니다 (예: `C:\Dev\N3`, `~/dev/N3`).
- 개별 프로젝트 폴더 이름은 위 이름을 그대로 사용합니다.
- 경로에 한글이나 공백이 없는 위치를 권장합니다 (Unity, 빌드 도구 문제 예방).

## 1. 필요한 프로그램 설치

| 프로그램 | 버전 | 용도 | 설치 |
| --- | --- | --- | --- |
| Git | 최신 | 저장소 받기 | <https://git-scm.com> |
| Node.js | **26.14.0** (LTS) | 서버 실행·빌드 | <https://nodejs.org> |
| Docker Desktop | 최신 | 로컬 Docker 실행 | <https://www.docker.com/products/docker-desktop/> |
| MongoDB | 8.x | 로컬 환경에서만 필요 (Docker를 쓰면 불필요) | <https://www.mongodb.com/try/download/community> |

설치 확인:

```bash
git --version
node -v          # v26.14.0
docker --version
```

> Windows에서 Node를 winget으로 설치하려면: `winget install OpenJS.NodeJS.LTS`

## 2. 저장소 받기

```bash
# 공통 상위 폴더 만들기 (이미 있으면 생략)
mkdir N3
cd N3

# 이 저장소 받기
git clone <N3_Server 저장소 주소> N3_Server
cd N3_Server
```

## 3. 처음 한 번 실행할 것

```bash
# 1) 패키지 설치
npm install

# 2) Protobuf 코드 생성 (생성된 코드는 Git에 없으므로 반드시 실행)
npm run proto

# 3) 환경 변수 파일 만들기
cp .env.example .env          # Windows PowerShell: Copy-Item .env.example .env
npm run keys:battle-ticket    # 전투 입장권 키를 .env 에 추가 (없으면 서버가 시작하지 않음)
```

- `npm run proto`를 처음 실행하면 `protoc` 36.2를 GitHub 공식 릴리스에서 자동으로 내려받습니다 (인터넷 필요).
- 이 단계를 건너뛰면 `src/generated/`가 없어서 서버가 실행되지 않습니다.

## 4. 실행: 환경 선택

### A. 로컬 환경 (일반 개발)

PC에 설치한 MongoDB를 사용합니다.

```bash
npm run dev
```

아래처럼 나오면 정상입니다.

```text
[mongo] connected: n3
{"level":30, ... "msg":"Server listening at http://0.0.0.0:3000"}
```

확인: 브라우저나 curl로 <http://localhost:3000/health> 접속 → `200` 응답 (본문은 Protobuf 바이너리)

> MongoDB를 설치하기 싫다면 `docker compose up -d mongo`로 MongoDB만 Docker로 띄우고,
> `.env`의 `MONGO_URI`를 `mongodb://localhost:27018`로 바꾼 뒤 `npm run dev` 하세요.

### B. 로컬 Docker

Docker Desktop을 켠 상태에서 실행합니다. 서버와 MongoDB가 모두 컨테이너로 뜹니다.

```bash
docker compose up -d --build     # 빌드 후 실행
docker compose logs -f server    # 서버 로그 보기
docker compose down              # 중지
docker compose down -v           # 중지 + MongoDB 데이터 삭제
```

| 컨테이너 | 호스트 포트 | 설명 |
| --- | --- | --- |
| `n3-server` | `3000` | 접속·매칭 서버 |
| `n3-mongo` | `127.0.0.1:27018` | MongoDB (이 PC에서만. 로컬 MongoDB의 27017과 겹치지 않게 27018 사용) |

MongoDB Compass로 볼 때는 `mongodb://localhost:27018`로 접속합니다.

### C. 클라우드 Docker 배포

Docker가 설치된 클라우드 VM(AWS EC2, GCP, Azure 등)에 배포합니다. 이미지는 GitHub CI가 만들어 레지스트리(GitHub Container Registry, GHCR)에 올리고, VM에서는 받아서 실행만 합니다.

compose 파일은 두 개로 나뉘어 있어, **한 VM에 전부** 두거나 **전투 서버만 다른 VM**에 둘 수 있습니다. 서비스별 개별 업데이트 절차와 주의점은 [DEPLOYMENT.md](DEPLOYMENT.md)를 봅니다.

| 파일 | 서비스 |
| --- | --- |
| `docker-compose.prod.yml` | 메인 서버 + MongoDB |
| `docker-compose.battle.prod.yml` | 전투 서버 |

#### ① 이미지 준비 (GitHub CI)

| 이미지 | 만드는 워크플로 | 언제 |
| --- | --- | --- |
| 메인 서버 `ghcr.io/<N3_Server 저장소 소유자>/n3-server` | N3_Server **N3 메인 서버** | Dev·main 푸시 때 자동 (테스트 통과 시), 또는 Actions에서 수동 실행 |
| 전투 서버 `ghcr.io/lkhwcf-arch/graftwake-battle` | GRAFTWAKE **GRAFTWAKE 빌드** | Actions에서 `target: server`로 수동 실행 |

- 태그: `0.1.<실행 번호>`, `sha-<커밋 12자리>`, 브랜치 이름, 기본 브랜치 빌드는 `latest`. 각 실행의 결과 요약에 나옵니다.
- CI 없이 PC에서 메인 서버 이미지를 직접 올려야 할 때:

```bash
docker login ghcr.io -u <github-username>      # 토큰: write:packages 권한
docker build --platform linux/amd64 -t ghcr.io/<github-username>/n3-server:latest .
docker push ghcr.io/<github-username>/n3-server:latest
```

#### ② 클라우드 VM 준비 (최초 1회)

1. Docker와 Docker Compose 설치
2. 방화벽(보안 그룹) 열기. MongoDB 포트는 열지 않음
   - 메인 서버 VM: `3000/tcp`
   - 전투 서버 VM: `7777/udp`
3. compose 파일과 환경 변수 파일을 VM에 복사 (환경 변수 파일은 `.env.production.example`을 복사해서 값 채우기)
   - 한 VM에 전부: `docker-compose.prod.yml`, `docker-compose.battle.prod.yml`, `.env.production`
   - 전투 서버만 다른 VM: 그 VM에 `docker-compose.battle.prod.yml`과 `.env.battle` (`BATTLE_IMAGE`, `INTERNAL_API_KEY`, `MAIN_SERVER_URL`, `BATTLE_TICKET_PUBLIC_KEYS`만 필요)
4. 이미지가 비공개라면 VM에서 `docker login ghcr.io` (토큰: `read:packages` 권한). 두 이미지의 소유자가 다르면 그 토큰이 양쪽 패키지를 모두 읽을 수 있어야 합니다

#### ③ 실행 및 업데이트 (클라우드 VM)

한 VM에 전부 둘 때는 매번 같은 옵션을 쓰므로 변수로 묶어 둡니다.

```bash
DC="docker compose -f docker-compose.prod.yml -f docker-compose.battle.prod.yml --env-file .env.production"
$DC up -d                       # 전체 실행
$DC pull server && $DC up -d server    # 메인 서버만 교체
$DC pull battle && $DC up -d battle    # 전투 서버만 교체
$DC logs -f server battle       # 로그
```

전투 서버를 다른 VM에 둘 때:

```bash
# 메인 서버 VM
docker compose -f docker-compose.prod.yml --env-file .env.production up -d
# 전투 서버 VM
docker compose -f docker-compose.battle.prod.yml --env-file .env.battle up -d
```

- 교체 전 확인할 것(진행 중인 전투, 순서, 백업)은 [DEPLOYMENT.md](DEPLOYMENT.md)에 있습니다. 메인 서버나 전투 서버를 교체하면 진행 중인 방과 전투가 사라집니다.
- 클라이언트 `cloud` 접속 설정(GRAFTWAKE `Content/n3.v1.NetworkProfile/cloud.json`)에 메인 서버 주소와 전투 서버 주소를 넣어야 cloud 빌드가 접속합니다.

> **주의**: MongoDB 아이디/비밀번호는 데이터 볼륨이 **처음 만들어질 때만** 적용됩니다.
> 나중에 `.env.production`의 비밀번호를 바꿔도 기존 DB에는 반영되지 않습니다.

## 5. Protobuf 작업 방법

모든 클라이언트-서버 패킷은 Protobuf를 사용하고, `.proto` 원본은 **이 저장소의 `proto/` 폴더 하나**에서만 관리합니다.

1. `proto/n3/v1/` 아래에 `.proto` 파일을 추가하거나 수정합니다.
2. `npm run proto`를 실행합니다.
   - 규칙 검사 (`buf lint`)
   - TypeScript 코드 생성 → `src/generated/`
   - C# 코드 생성 → `generated/csharp/` (Unity 클라이언트·Mirror 서버용)
3. 바뀐 `.proto` 파일만 커밋합니다. 생성된 코드는 Git에 올리지 않습니다.

작성 규칙:

- 패키지는 `n3.v1`, C# 네임스페이스는 `N3.Protocol.V1`
- 이미 배포된 필드 번호는 바꾸거나 재사용하지 않습니다 (필드를 지울 때는 `reserved` 처리).
- enum의 0번 값은 `XXX_UNSPECIFIED`로 둡니다.

> 생성된 C# 코드는 `npm run proto` 다음에 `npm run proto:client`로 같은 상위 폴더의 `../GRAFTWAKE`에 복사합니다 ([설계 6장](BATTLE_SERVER_DESIGN.md#6-protobuf와-콘텐츠-데이터)).
>
> 프로젝트가 늘어나 공용 라이브러리가 필요해지면, Protobuf 정의와 코드 생성을 별도 저장소 `N3_Protocol`로 분리합니다.
> 그때는 `proto/` 원본이 `N3_Protocol`로 옮겨지고, 이 서버는 같은 상위 폴더의 `../N3_Protocol`에서 코드를 가져다 씁니다.

## 6. 환경 변수

`.env`와 `.env.production`은 Git에 올라가지 않습니다. 비밀번호 등은 팀 내부 채널로 따로 공유합니다.

| 이름 | 사용 환경 | 기본값 | 설명 |
| --- | --- | --- | --- |
| `PORT` | 전체 | `3000` | HTTP 서버 포트 |
| `MONGO_URI` | 로컬 | `mongodb://localhost:27017` | MongoDB 접속 주소 (Docker에서는 compose가 자동 설정) |
| `MONGO_DB` | 전체 | `n3` | 데이터베이스 이름 |
| `DOCS_ENABLED` | 전체 | 로컬 켜짐 / 로컬 Docker 켜짐 / 클라우드 꺼짐 | `/docs` API 문서(Swagger UI) 노출. 비워 두면 `NODE_ENV=production`일 때만 꺼짐 |
| `CONTENT_DIR` | 전체 | 저장소 `content/` (Docker 이미지는 `/app/content`) | 기획 콘텐츠 JSON 폴더. 보통 비워 둠 ([content/README.md](../content/README.md)) |
| `INTERNAL_API_KEY` | 전체 | 없음 (Docker 필수) | 전투 동기화 서버와 공유하는 내부 API 키. 비어 있으면 내부 API가 모두 거부됨 |
| `INTERNAL_PORT` | 전체 | `3001` | 내부 API 포트. 공개 포트(`PORT`)와 따로 열림 |
| `INTERNAL_HOST` | 전체 | `127.0.0.1` (Docker는 compose가 `0.0.0.0`, 포트는 publish 안 함) | 내부 API를 열 주소 |
| `TRUST_PROXY` | 클라우드 | 비움 (믿지 않음) | 공개 API 앞 로드밸런서·프록시를 믿고 `X-Forwarded-For`의 접속자 IP를 쓸지. 프록시 IP·대역 목록(`10.0.0.5,10.0.1.0/24`) 또는 프록시 단계 수(`1`). 로그의 IP와 IP별 로그인 제한에 쓰임. 프록시 없이 받으면 비워 둠. `true`는 IP 위조가 가능해 서버가 시작하지 않음 |
| `INTERNAL_BIND` | 클라우드 | `127.0.0.1` | 메인 서버 VM에서 내부 API를 열 호스트 주소. 전투 서버가 다른 VM일 때만 사설 IP로 |
| `BATTLE_TICKET_SIGNING_KEY` | 전체 | 없음 (필수) | 전투 입장권 서명 비밀키 `<key_id>:<base64>`. `npm run keys:battle-ticket`으로 만듦. 메인 서버에만 둠 |
| `BATTLE_TICKET_PUBLIC_KEYS` | 전투 서버 | 없음 (필수) | 위 비밀키의 공개키. compose가 전투 서버에 넘김. 비밀 아님 |
| `SERVER_IMAGE` | 클라우드 | 없음 (필수) | 실행할 서버 이미지 주소 |
| `MONGO_USER` | 클라우드 | 없음 (필수) | MongoDB 관리자 아이디 |
| `MONGO_PASSWORD` | 클라우드 | 없음 (필수) | MongoDB 관리자 비밀번호 (영문/숫자 권장) |

## 7. 자주 생기는 문제

| 증상 | 원인 / 해결 |
| --- | --- |
| `Cannot find module './generated/...'` | `npm run proto`를 실행하지 않음 |
| `npm install` 때 `EBADENGINE` 경고 | Node 버전이 26.14.0보다 낮음 → Node 업그레이드 |
| `MongoServerSelectionError` / 접속 실패 | MongoDB가 꺼져 있음 → MongoDB 서비스 실행 또는 Docker 방식 사용 |
| `EADDRINUSE: 3000` | 다른 프로그램이 3000 포트 사용 중 → `.env`의 `PORT` 변경 |
| `docker compose` 실행 시 연결 오류 | Docker Desktop이 꺼져 있음 → Docker Desktop 실행 |
| 다른 PC에서 `서버에 연결할 수 없음` | 다른 PC에서 `Test-NetConnection <개발자 PC IPv4> -Port 3000` 실행. 실패하면 `team.json` IP, 같은 사내망, Windows 방화벽의 TCP 3000을 확인 |
| TCP 3000은 성공하지만 로그인 로그가 없음 | 전달한 클라이언트가 `team` 프로필로 빌드됐는지 확인. Unity 에디터는 항상 `local` 프로필(`localhost`)을 사용 |
| 로그인은 성공하지만 전투 입장이 안 됨 | UDP 7777 방화벽과 `rooms/battle-ticket` 로그, 전투 서버의 입장 요청/거절 로그를 순서대로 확인 |
| team 접속이 느림 | `Measure-Command { Invoke-WebRequest http://<개발자 PC IPv4>:3000/rooms -UseBasicParsing }`로 HTTP 지연과 Unity 전투 씬 로딩 지연을 분리 |
