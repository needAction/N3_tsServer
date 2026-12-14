# N3 전체 구조

> **현재 구현 기준 보정 (2026-12-09)**
>
> 이 문서는 서버·클라이언트·전투 서버의 경계와 목표 구조를 함께 설명합니다. 아래 내용 중 `계획` 또는 `미정` 표기가 있는 항목은 아직 구현 완료로 보지 않습니다. 현재 코드 검증 결과, `GRAFTWAKE` 전투 서버는 Mirror 입장권 검증·재접속·전투 시작/종료·메인 서버 setup/result 연동까지 구현되어 있습니다. 실제 전투 판정·AI·스폰·웨이브·보상 집계는 아직 확인되지 않았습니다. 또한 `MapInfo`는 현재 빈 Protobuf 메시지이고 양쪽 콘텐츠 폴더에는 실제 게임 데이터가 없습니다.

## 0. 현재 상태와 개선 우선순위

| 영역 | 현재 확인된 상태 | 우선 개선 |
| --- | --- | --- |
| 메인 서버 | Fastify + TypeScript, 방/초대는 메모리, 시작 방과 결과는 MongoDB, 콘텐츠는 시작 시 검증·메모리 로드 | 토큰 기반 신원 검증, 다중 인스턴스용 Redis/Mongo 상태 저장, rate limit·TLS·관측성 |
| 전투 서버 | Unity Dedicated + Mirror KCP, 방별 물리 씬, 입장/재접속/시작·종료 패킷, setup/result 재시도 | 전투 Tick·상태 머신·명령/이벤트, 판정/AI/스폰/보상, 결과 outbox와 복구 |
| 클라이언트 | Unity Windows 빌드, ID/비밀번호 인증, HTTP/Mirror 연결, Protobuf 패킷, `local/team/cloud` 빌드 프로필, 기본 상태 표시 | 실제 입력·UI·연출을 Client asmdef로 격리하고 서버 이벤트 기반으로 구현 |
| 데이터 | `proto/`가 계약 원본, JSON을 서버/Unity에서 각각 검증, Unity 빌드 시 `.pb` 패키징 | 안정 ID, 필수값/범위/중복/교차 참조 검증, content/protocol revision과 호환성 검사 |

**운영 전제:** 현재 메인 서버는 단일 인스턴스 전제입니다. 대기 방·초대·presence가 프로세스 메모리에 있으므로 수평 확장은 Redis 또는 MongoDB의 원자적 상태 전환을 도입한 뒤 진행해야 합니다.

N3 프로젝트 전체를 그림으로 정리한 문서입니다. 프로그램 구성, 저장소와 코드, 데이터, 전투 한 판의 흐름, 빌드와 배치를 다룹니다.
세부 규칙은 각 장 끝의 링크를 따라갑니다.

- 대상: N3 개발자 (서버·클라이언트)
- 작성일: 2026-12-09 · Unity 6000.3.30f1 · Mirror 96.11.6 · Node.js + TypeScript · MongoDB 8.3

## 목차

1. [시스템 구성](#1-시스템-구성)
2. [저장소와 코드 구조](#2-저장소와-코드-구조)
3. [데이터: Protobuf와 콘텐츠](#3-데이터-protobuf와-콘텐츠)
4. [전투 한 판의 흐름](#4-전투-한-판의-흐름)
5. [전투 서버 내부](#5-전투-서버-내부)
6. [환경별 배치: local / team / cloud](#6-환경별-배치-local--team--cloud)
7. [빌드와 배포](#7-빌드와-배포)
8. [핵심 규칙 요약](#8-핵심-규칙-요약)
9. [문서 지도](#9-문서-지도)
10. [개선 백로그](#10-개선-백로그)

## 1. 시스템 구성

N3는 **세 프로그램**과 **DB 하나**로 이루어집니다. 세 프로그램은 각각 독립적으로 실행되고, 정해진 API로만 통신합니다.

```mermaid
flowchart LR
    C["클라이언트<br/>Unity · Windows"]
    M["메인 서버 N3_Server<br/>TypeScript · Fastify<br/>TCP 3000"]
    B["전투 동기화 서버<br/>Unity Dedicated Server · Mirror<br/>UDP 7777"]
    D[("MongoDB<br/>유저 · 전투 결과")]

    C -- "HTTP + Protobuf<br/>회원가입 · 로그인 · 방 · 초대" --> M
    C -- "Mirror KCP<br/>입장 · 입력 · 전투 상태" --> B
    B -- "내부 API HTTP + Protobuf<br/>x-internal-key<br/>setup · result" --> M
    M -- "유저 · 결과 저장" --> D
```

| 프로그램 | 만드는 곳 | 맡는 일 | 맡지 않는 일 |
| --- | --- | --- | --- |
| 메인 서버 | N3_Server | 회원가입·로그인, 방·초대 매칭, 시드 생성과 맵 생성, 전투 결과 저장 | 전투 계산, 실시간 동기화 |
| 전투 동기화 서버 | GRAFTWAKE 서버 빌드 | 전투 계산 전부(서버 권한), 실시간 상태 동기화, 결과 보고 | DB 접근, 매칭 |
| 클라이언트 | GRAFTWAKE 클라이언트 빌드 | 입력 전송, 받은 상태 표시와 연출 | 전투 계산, 판정 |

- 전투 서버가 메인 서버를 호출합니다. 메인 서버는 전투 서버의 주소나 상태를 몰라도 됩니다.
- 전투 서버 한 대가 여러 방을 맡습니다 (현재 10방 이하 운영).

## 2. 저장소와 코드 구조

두 저장소를 **같은 상위 폴더**에 둡니다. 스크립트와 빌드가 `../GRAFTWAKE`, `../N3_Server` 같은 상대 경로로 서로를 찾습니다.

```mermaid
flowchart TB
    subgraph ROOT["N3_project/"]
        subgraph NS["N3_Server 저장소"]
            PROTO["proto/n3/v1/*.proto<br/>모든 데이터 구조의 원본"]
            SRC["src/<br/>http · matchmaking · db · config"]
            SCR["scripts/<br/>gen-proto · sync-proto-client · dev-start-room"]
            DC["docker-compose.yml<br/>server · mongo · battle"]
        end
        subgraph GW["GRAFTWAKE 저장소 (Unity)"]
            ASM["Assets/3.Script/<br/>어셈블리 5개"]
            CONT["Content/<br/>콘텐츠 JSON 원본"]
            DOCK["Docker/BattleServer/<br/>전투 서버 Dockerfile"]
            CI[".github/workflows/build.yml"]
        end
    end
    PROTO -- "npm run proto → proto:client<br/>C# 코드 복사" --> ASM
    DC -- "Builds/Server를 이미지로" --> DOCK
```

### 2.1 N3_Server (메인 서버)

```mermaid
flowchart LR
    IDX[index.ts<br/>시작·종료] --> HTTP[http/server.ts<br/>Fastify · Protobuf 본문]
    HTTP --> R1[routes/rooms.ts<br/>클라이언트용]
    HTTP --> R2[routes/internal.ts<br/>전투 서버용]
    HTTP --> R3[routes/health.ts]
    HTTP --> R4[routes/auth.ts<br/>회원가입·로그인]
    R4 --> US[session/users.ts<br/>비밀번호 scrypt 해시]
    US --> UDB[(users)]
    R1 --> MM[matchmaking/rooms.ts<br/>방·초대 메모리 관리<br/>시작 시 시드·맵 생성]
    R2 --> MM
    MM --> MAP[matchmaking/map.ts<br/>시드 → MapInfo]
    R2 --> BR[matchmaking/battleResults.ts]
    BR --> DB[(db/mongo.ts<br/>battle_results)]
    MM --> SR[matchmaking/startedRooms.ts<br/>시작된 방 저장·복구]
    SR --> SDB[(started_rooms)]
```

- 방과 초대는 서버 메모리에 있습니다 (서버 1대 기준). 시작된 방만 MongoDB `started_rooms`에도 저장해, 메인 서버를 다시 시작해도 진행 중인 전투의 setup·결과 보고가 이어집니다.
- 회원가입과 로그인은 있습니다 (`session/`, MongoDB `users`: 아이디와 비밀번호 해시). 로그인하면 액세스 토큰을 발급하고(MongoDB `sessions`, 해시만 저장, 아이디당 하나), 방 API는 토큰으로 요청자를 정합니다.
- 로그인 실패 시 "없는 아이디"와 "비밀번호 틀림"을 구분해 알려 줍니다. 아이디 존재 여부가 드러나므로 출시 전에 다시 검토합니다.

### 2.2 GRAFTWAKE 어셈블리

GRAFTWAKE 한 프로젝트에서 클라이언트와 전투 서버를 따로 빌드합니다. 코드 경계는 어셈블리(asmdef)로 나눕니다.

```mermaid
flowchart BT
    PB["Google.Protobuf.dll"]
    MIR["Mirror"]
    P["N3.Protocol<br/>proto 생성 코드"]
    S["N3.Shared<br/>Mirror 메시지 · 접속 설정 · ContentStore"]
    CL["N3.Client<br/>!UNITY_SERVER<br/>BattleClient · 입력 · 화면"]
    SV["N3.Server<br/>UNITY_SERVER 또는 에디터<br/>BattleServer · MainServerApi"]
    ED["N3.Editor<br/>에디터 전용<br/>N3Build · ContentBuilder · LocalDocker"]

    P --> PB
    S --> P
    S --> MIR
    CL --> S
    SV --> S
    ED --> S
```

| 빌드 | 들어가는 어셈블리 | 빠지는 어셈블리 |
| --- | --- | --- |
| 클라이언트 (Windows) | Protocol, Shared, Client | Server, Editor |
| 전투 서버 (Linux Dedicated Server) | Protocol, Shared, Server | Client, Editor |
| 에디터 | 전부 | - |

- 서버 코드(내부 API 호출, 전투 판정)는 클라이언트 빌드에 들어가지 않습니다.
- `Assets/3.Script/UI`처럼 asmdef가 없는 폴더는 Unity 기본 어셈블리(Assembly-CSharp)로 들어가 양쪽 빌드에 모두 포함됩니다. 클라이언트 전용 코드라면 N3.Client로 옮기는 것이 좋습니다.

자세히: [전투 서버 설계 3장](BATTLE_SERVER_DESIGN.md#3-코드-경계-서버-코드와-클라이언트-코드)

## 3. 데이터: Protobuf와 콘텐츠

**모든 데이터 구조의 기반은 Protobuf**입니다. JSON은 사람이 직접 만들고 고치는 콘텐츠 작업에만 쓰고, 그때도 `.proto` 메시지의 JSON 형태를 씁니다.

```mermaid
flowchart LR
    PROTO["N3_Server/proto/*.proto<br/>원본"]
    PROTO -- "npm run proto" --> TS["src/generated<br/>TypeScript"]
    PROTO -- "npm run proto" --> CS["generated/csharp<br/>C#"]
    CS -- "npm run proto:client" --> GEN["GRAFTWAKE<br/>Protocol/Generated<br/>(커밋함)"]

    JSON["GRAFTWAKE/Content/<br/>메시지이름/이름.json"]
    JSON -- "에디터 플레이: JSON 그대로" --> STORE["ContentStore.Load"]
    JSON -- "빌드 때 ContentBuilder" --> PBF["StreamingAssets/Content/*.pb"]
    PBF -- "빌드 결과에서" --> STORE

    SJSON["N3_Server/content/<br/>메시지이름/이름.json<br/>기획 데이터"]
    SJSON -- "메인 서버 시작 시 읽기·검사" --> MEM["메인 서버 메모리"]
    MEM -- "매칭 성공 시 가공" --> MI["MapInfo → BattleSetup.map<br/>전투 서버로"]
```

| 콘텐츠 위치 | 쓰는 곳 | 바꾸면 |
| --- | --- | --- |
| N3_Server `content/` | 메인 서버 (맵·스테이지 등을 가공해 전투 서버로 전달) | 메인 서버만 재배포 |
| GRAFTWAKE `Content/` | 클라이언트·전투 서버 (접속 설정 등 빌드에 들어가는 데이터) | Unity 다시 빌드 |

| 구분 | 포맷 |
| --- | --- |
| 데이터 구조 정의 | `.proto` (N3_Server `proto/`) |
| 클라이언트 ↔ 메인 서버, 전투 서버 ↔ 메인 서버 | HTTP + Protobuf 바이너리 |
| 클라이언트 ↔ 전투 서버, 직접 정의한 메시지 | Mirror 메시지에 Protobuf 바이트를 담음 |
| 클라이언트 ↔ 전투 서버, 위치 같은 연속 값 | 예외: Mirror 내장 동기화 (`NetworkTransform`, `SyncVar`) |
| 콘텐츠 작업 (맵, 접속 설정, 데이터 테이블) | JSON으로 작성 → 빌드 때 Protobuf 바이너리로 변환 |
| MongoDB 저장 | 메시지의 JSON 형태 |

| proto 파일 | 내용 | 쓰는 곳 |
| --- | --- | --- |
| `auth.proto` | 회원가입, 로그인 | 클라이언트 ↔ 메인 서버 |
| `room.proto` | 방, 초대 | 클라이언트 ↔ 메인 서버 |
| `internal.proto` | 전투 준비(참가자, 맵), 전투 결과 | 전투 서버 ↔ 메인 서버 |
| `battle.proto` | 입장 요청·응답, 전투 시작·종료 | 클라이언트 ↔ 전투 서버 |
| `map.proto` | 맵 정보 (형식은 기획 확정 후) | 메인 서버 → 전투 서버 → 클라이언트 |
| `build.proto` | 빌드 정보, 접속 설정 | Unity 빌드 (통신 패킷 아님) |
| `common.proto` | 공통 에러, 헬스 체크 | 전체 |

자세히: [README 데이터 포맷](../README.md#데이터-포맷-protobuf-기반-json은-데이터-관리용), [전투 서버 설계 6장](BATTLE_SERVER_DESIGN.md#6-protobuf와-콘텐츠-데이터)

## 4. 전투 한 판의 흐름

매칭부터 결과 저장까지입니다. 방 매칭 기준이며, 초대 매칭은 수락하는 순간 바로 시작된다는 점만 다릅니다.

```mermaid
sequenceDiagram
    autonumber
    actor A as 클라이언트 A (방장)
    actor B as 클라이언트 B
    participant M as 메인 서버
    participant BS as 전투 서버
    participant DB as MongoDB

    A->>M: /rooms/create
    B->>M: /rooms/join → /rooms/ready
    A->>M: /rooms/mine 폴링 (can_start)
    A->>M: /rooms/start
    Note over M: 시드 생성 → 맵 생성 (한 번만)<br/>시드와 맵은 클라이언트에 주지 않음
    M-->>A: Room STARTED (맵 없음)
    M-->>B: /rooms/mine 폴링으로 STARTED 확인

    A->>BS: Mirror 접속 + JoinBattleRequest(room_id, player_id)
    BS->>M: /internal/battles/setup
    M-->>BS: BattleSetup (참가자 명단, 맵)
    BS-->>A: JoinBattleResponse ACCEPTED
    B->>BS: Mirror 접속 + JoinBattleRequest
    BS-->>B: JoinBattleResponse ACCEPTED
    BS-->>A: BattleStart (참가자, 필요한 맵 정보)
    BS-->>B: BattleStart

    loop 전투 (1~4스테이지)
        A->>BS: 입력
        B->>BS: 입력
        Note over BS: 판정·몬스터 AI·웨이브 진행<br/>모두 전투 서버에서 계산
        BS-->>A: 상태 동기화 · 이벤트
        BS-->>B: 상태 동기화 · 이벤트
    end

    BS-->>A: BattleEnd
    BS-->>B: BattleEnd
    BS->>M: /internal/battles/result
    M->>DB: battle_results 저장 (시드 포함)
    M-->>BS: 204
```

- 결과 없이 끝난 전투(맵 로드 실패, 전원 이탈)는 `/internal/battles/abort`로 알리고, 메인 서버는 전적 없이 방만 지웁니다 (협동 게임).

- 끊김: 전투 서버가 자리를 5초 동안 비워 두고, 플레이어마다 3번까지 재접속을 받습니다 (임시 규칙).
- 결과 보고가 실패하면 전투 서버가 1·2·4·8초 간격으로 다시 보냅니다. 같은 결과를 다시 보내도 안전합니다.

자세히: [README 매칭 흐름](../README.md#매칭-흐름), [전투 서버 설계 5장](BATTLE_SERVER_DESIGN.md#5-n3_server-연결-흐름)

## 5. 전투 서버 내부

한 프로세스가 여러 방을 맡고, 방마다 씬을 하나씩 따로 띄웁니다. 방끼리는 물리와 시야가 섞이지 않습니다.

```mermaid
flowchart TB
    ENV["환경 변수<br/>MAIN_SERVER_URL · INTERNAL_API_KEY<br/>BATTLE_PORT · BATTLE_ROOM_WARN"] --> BOOT["BattleServerBootstrap<br/>ServerSettings 검사"]
    BOOT --> NM["ServerNetworkManager<br/>KCP UDP 7777<br/>SceneInterestManagement"]
    NM --> AUTH["ServerBattleAuthenticator<br/>JoinBattleRequest 확인"]
    AUTH --> BSV["BattleServer<br/>방 목록 · 입장 · 끊김 · 종료"]
    BSV <--> API["MainServerApi<br/>setup · result<br/>재시도"]
    API <--> MAIN["메인 서버 /internal"]
    BSV --> R1["BattleRoom 1<br/>전용 씬 · 물리 분리"]
    BSV --> R2["BattleRoom 2<br/>전용 씬 · 물리 분리"]
    BSV --> RN["…"]
```

방 하나 안에서 처리하는 정보(전투 서버 책임 범위):

```mermaid
mindmap
  root((BattleRoom))
    기본
      플레이어 입력
      플레이어 상태
      몬스터 스폰
      몬스터 상태
      맵 변화
      웨이브 진행
    전투 판정
      피격 · 대미지
      투사체
      상태 이상
      쿨타임
      사망 · 낙사
    몬스터 AI
      타깃 · 경로
      보스 패턴
    맵 상호작용
      함정
      바닥 버튼
      문 · 스테이지 이동
    아이템
      배치
      자동 루팅
      개인 인벤토리
    흐름
      전투 단계
      연출 동기화
      승패 판정
    세션
      재접속 복구
      이탈
    결과
      통계
      보상 집계
```

- 기획 결정: 협동 플레이, 팀킬 없음, 한 전투 = 1~4스테이지 전체, 도중 합류 없음, 아이템은 개별 사용과 자동 루팅, 아이템 위치는 서버가 제공.
- 규칙 값(웨이브 구성, 맵 변화 조건, 보스 패턴)은 코드가 아니라 콘텐츠 데이터에 둡니다. 데이터 구조는 기획 확정 후 정합니다.

자세히: [전투 서버 설계 9장](BATTLE_SERVER_DESIGN.md#9-전투-서버가-처리하는-정보-책임-범위)

## 6. 환경별 배치: local / team / cloud

같은 코드에서 빌드 인자만 바꿔 접속 대상을 고릅니다. 브랜치로 나누지 않습니다.

```mermaid
flowchart LR
    subgraph DEV["개발자 PC"]
        ED["Unity 에디터 · local 빌드"]
        subgraph DOCKER["Docker Desktop"]
            S1["n3-server :3000"]
            B1["n3-battle :7777/udp"]
            M1[("n3-mongo :27018")]
        end
    end
    TEAM["다른 작업자 PC<br/>team 빌드"]
    subgraph CLOUD["클라우드 (주소 미정)"]
        S2["n3-server"]
        B2["n3-battle"]
        M2[("n3-mongo")]
    end
    PLAYER["cloud 빌드"]

    ED -- "localhost:3000<br/>127.0.0.1:7777" --> DOCKER
    TEAM -- "사내망 192.168.1.34<br/>:3000 · :7777" --> DOCKER
    PLAYER -. "https · 미정" .-> CLOUD
    B1 -- "http://server:3001 (내부 포트)" --> S1
    S1 --> M1
```

| 접속 설정 | 메인 서버 | 전투 서버 | 쓰는 경우 |
| --- | --- | --- | --- |
| `local` | `http://localhost:3000` | `127.0.0.1:7777` | 내 PC에서 에디터·빌드로 테스트 |
| `team` | `http://192.168.1.34:3000` | `192.168.1.34:7777` | 같은 사무실의 다른 작업자가 개발자 PC Docker에 접속 |
| `cloud` | 미정 (https 필수) | 미정 | 실제 서비스 |

- 접속 설정 원본: GRAFTWAKE `Content/n3.v1.NetworkProfile/*.json`. 에디터는 항상 `local`입니다.
- 전투 서버 설정은 컨테이너 환경 변수로만 넣습니다. 이미지는 환경과 상관없이 하나입니다.
- `INTERNAL_API_KEY`는 메인 서버와 전투 서버 컨테이너에만 있습니다. 클라이언트 빌드와 저장소에는 넣지 않습니다.
- 클라우드용 운영 compose는 `docker-compose.prod.yml`(메인 서버 + MongoDB)과 `docker-compose.battle.prod.yml`(전투 서버) 두 개입니다. 함께 실행하면 VM 한 대, 따로 실행하면 전투 서버만 다른 VM에 둘 수 있습니다. 모두 GHCR 이미지를 받아 실행하고, MongoDB는 외부 포트를 열지 않습니다. VM과 주소는 클라우드 확정 후 정합니다. 서비스별 개별 업데이트는 [DEPLOYMENT.md](DEPLOYMENT.md).

자세히: [전투 서버 설계 4장, 7장](BATTLE_SERVER_DESIGN.md#4-접속-설정-local--cloud), [SETUP 실행 환경](SETUP.md#4-실행-환경-선택)

## 7. 빌드와 배포

```mermaid
flowchart LR
    subgraph LOCAL["개발자 PC"]
        U["Unity 메뉴 N3 > 빌드"]
        U -- "클라이언트 local/team/cloud" --> CB["Builds/Client-*/GRAFTWAKE.exe"]
        U -- "전투 서버 → 로컬 Docker" --> SB["Builds/Server/"]
        SB -- "docker compose --profile battle up" --> LB["n3-battle:local"]
    end
    subgraph GH["GitHub Actions: GRAFTWAKE 빌드"]
        W["workflow_dispatch<br/>target: client/server/both<br/>network: local/team/cloud"]
        W --> GC["클라이언트 빌드<br/>→ Artifact 7일 보관"]
        W --> GS["전투 서버 빌드<br/>→ Docker 이미지"]
    end
    subgraph GH2["GitHub Actions: N3 메인 서버"]
        PUSH["Dev·main 푸시 / 수동 실행<br/>PR은 테스트만"]
        PUSH --> T["빌드·테스트<br/>MongoDB 서비스 포함"]
        T --> GM["메인 서버 Docker 이미지"]
    end
    GS --> GHCR[("GHCR<br/>graftwake-battle<br/>n3-server")]
    GM --> GHCR
    GHCR -- "npm run docker:battle:pull" --> LB2["n3-battle<br/>(CI 이미지)"]
    GHCR -. "VM에서 pull → up<br/>(배포 자동화는 클라우드 확정 후)" .-> CLD["클라우드 VM<br/>prod compose 2개"]
```

| 결과물 | 로컬 | CI |
| --- | --- | --- |
| 클라이언트 | Unity 메뉴 **N3 > 빌드 > 클라이언트** | `target: client`, 결과물은 Actions Artifact |
| 전투 서버 | Unity 메뉴 **N3 > 빌드 > 전투 서버 → 로컬 Docker** | `target: server`, 결과물은 GHCR 이미지 (태그: 버전, 커밋, 브랜치, Dev는 `latest`) |
| 메인 서버 | `docker compose up -d --build` (Unity 빌드 불필요) | Dev·main 푸시 시 자동 (워크플로 "N3 메인 서버"). 테스트 통과 후 GHCR `n3-server` 이미지 (태그: 버전, 커밋, 브랜치, 기본 브랜치는 `latest`) |

- 빌드는 모두 `N3Build`를 거칩니다. 버전 기록(`BuildInfo.pb`), 접속 설정 검사, 콘텐츠 JSON → `.pb` 변환이 이 단계에서 일어납니다.
- GRAFTWAKE CI에는 GitHub 시크릿 `UNITY_EMAIL`, `UNITY_PASSWORD`, `UNITY_LICENSE`가 필요합니다. 메인 서버 CI는 시크릿이 필요 없습니다.
- 클라우드 VM 반영은 아직 수동입니다 ([SETUP C](SETUP.md#c-클라우드-docker-배포)). CI가 VM에 SSH로 접속해 자동 반영하는 단계는 클라우드 확정 후 추가합니다.

자세히: [전투 서버 설계 4.2, 7장](BATTLE_SERVER_DESIGN.md#7-빌드와-docker-배치)

## 8. 핵심 규칙 요약

1. **시드는 메인 서버 밖으로 나가지 않습니다.** 맵 생성에만 쓰고, 버그 재현용으로 `battle_results`에만 저장합니다.
2. **맵은 메인 서버 → 전투 서버 → 클라이언트 한 경로로만 갑니다.** 클라이언트용 `Room`에는 맵이 없습니다.
3. **전투 계산은 전투 서버만 해야 합니다.** 현재는 전투 세션 골격만 구현되어 있으며, 실제 전투 계산은 계획입니다.
4. **서버 사이 통신은 내부 API로만 합니다.** `x-internal-key`로 인증합니다.
5. **DB는 메인 서버만 씁니다.** 전투 서버와 클라이언트는 DB를 직접 다루지 않습니다.
6. **데이터 구조의 원본은 `.proto`입니다.** JSON은 콘텐츠 작업용이고, 통신 본문은 Protobuf입니다.
7. **환경은 빌드 인자와 환경 변수로 나눕니다.** 브랜치로 나누지 않습니다.

## 9. 문서 지도

| 알고 싶은 것 | 문서 |
| --- | --- |
| 처음 세팅, 실행 방법 | [SETUP.md](SETUP.md) |
| 서비스별 개별 배포, 배포 전 확인, 되돌리기 | [DEPLOYMENT.md](DEPLOYMENT.md) |
| 메인 서버 API, 매칭 흐름, 폴더 구조 | [README.md](../README.md) |
| 전투 서버·클라이언트 코드 경계, 접속 설정, 빌드, Docker, CI | [BATTLE_SERVER_DESIGN.md](BATTLE_SERVER_DESIGN.md) |
| 전투 서버가 처리하는 정보, 기획 결정 사항 | [BATTLE_SERVER_DESIGN.md 9장](BATTLE_SERVER_DESIGN.md#9-전투-서버가-처리하는-정보-책임-범위) |
| 콘텐츠 JSON 작성 규칙 | GRAFTWAKE `Content/README.md` |
| 메인 서버 API 직접 호출 | 로컬 실행 후 `http://localhost:3000/docs` |

## 10. 개선 백로그

### P0 — 보안·정합성·핵심 게임 데이터

1. 로그인 성공 시 만료 토큰을 발급하고 방 API에서 토큰 subject를 검증한다 (완료). Mirror 입장은 메인 서버가 서명한 1회용 입장권으로 확인한다 (완료).
2. 빈 `MapInfo`를 맵 ID·스폰·스테이지 참조 등 안정 ID 기반 메시지로 확장하고 Stage/Wave/Monster/Reward의 필수값·범위·중복·교차 참조를 서버와 Unity 양쪽에서 검사한다.
3. 전투 서버에 고정 Tick, 입력 명령, 상태 전이, 결과 이벤트, 난수 원천과 단위를 명시한다. `BattleRoom`은 현재 세션 골격이며 판정·AI·스폰·웨이브·보상 집계를 포함하지 않는다.
4. 내부 API 키를 회전 가능한 secret 또는 mTLS로 강화하고 TLS, 요청 크기 제한, rate limit, 감사 로그를 추가한다.

### P1 — 운영 확장·장애 복구·관측성

1. 대기 방·초대·presence를 Redis 또는 MongoDB로 이동하고 조건부 갱신으로 중복 시작을 막은 뒤 다중 메인 서버를 허용한다. 그 전까지는 단일 인스턴스만 운영한다.
2. `started_rooms`와 `battle_results`의 상태 전이를 request ID 기반 멱등 처리로 정리하고, 전투 서버 결과 outbox를 추가해 재시작 뒤에도 결과를 재전송한다.
3. 방 수, setup 지연, 연결 수, Tick 지연, 패킷률, 결과 재시도, Mongo 오류를 구조화 로그와 metrics로 수집하고 health/readiness를 분리한다.
4. 사용자 ID unique, 결과/방 TTL, 실제 조회 패턴별 MongoDB 인덱스를 검증하고 백업·복구 리허설을 추가한다.

### P1 — 성능

1. 프로파일링으로 병목을 확인한 뒤에만 풀링·LINQ/할당·문자열 로그·Protobuf 임시 버퍼를 최적화한다.
2. 플레이어·몬스터·투사체 풀의 reset 계약과 방 종료 시 씬·구독·타이머·HTTP 작업 해제 규칙을 명시한다.
3. Mirror 동기화를 reliable/unreliable 채널, 전송 빈도, 관심 영역별로 분리하고 방별 Tick 예산을 측정한다.

### P2 — 재현·호환성·검증

1. content revision, protocol version, build version, Tick/입력 순서/난수 seed를 결과와 함께 기록해 replay를 가능하게 한다.
2. 서버·클라이언트·프로토콜 호환성 매트릭스와 contract test를 추가한다.
3. 동시 방 수, UDP 패킷률, Mongo 지연, 결과 재시도율을 부하 테스트하고 측정 결과로 서버 분리/샤딩을 결정한다.

문서의 `현재` 항목은 코드 경로와 설정을 확인한 사실만 기록하고, 위 백로그 항목을 구현 완료로 승격할 때는 관련 코드·Protobuf 변경·테스트를 함께 갱신합니다.
