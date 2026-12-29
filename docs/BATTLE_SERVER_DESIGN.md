# 전투 서버(Mirror)·클라이언트 설계

GRAFTWAKE(Unity) 프로젝트 하나에서 **클라이언트**와 **전투 동기화 서버**를 따로 빌드하고, 전투 서버를 Docker로 띄워 N3_Server와 연결하는 설계입니다.
이 문서는 설계와 현재 구현의 경계를 함께 기록합니다. 현재 GRAFTWAKE에는 클라이언트·전투 서버 코드와 `N3 > 빌드` 프로필 빌드 스크립트가 추가되어 있으며, 아래에서 아직 구현되지 않은 전투 규칙은 별도로 표시합니다.

- 대상: N3 개발자 (서버·클라이언트)
- 기준: [README의 서버 구조 핵심 규칙 1~5](../README.md#서버-구조의-핵심), [내부 API](../README.md#내부-api-전투-동기화-서버-전용)
- 작성일: 2026-12-09 · Unity 6000.3.30f1 · Mirror 96.11.6

## 목차

1. [전체 그림](#1-전체-그림)
2. [폴더 규칙](#2-폴더-규칙)
3. [코드 경계: 서버 코드와 클라이언트 코드](#3-코드-경계-서버-코드와-클라이언트-코드)
4. [접속 설정: local / team / cloud](#4-접속-설정-local--team--cloud)
5. [N3_Server 연결 흐름](#5-n3_server-연결-흐름)
6. [Protobuf와 콘텐츠 데이터](#6-protobuf와-콘텐츠-데이터)
7. [빌드와 Docker 배치](#7-빌드와-docker-배치)
8. [미정 사항과 후속 작업](#8-미정-사항과-후속-작업)
9. [전투 서버가 처리하는 정보 (책임 범위)](#9-전투-서버가-처리하는-정보-책임-범위)

## 1. 전체 그림

```mermaid
flowchart LR
    subgraph GW[GRAFTWAKE 저장소 - 하나의 Unity 프로젝트]
        SH[공용 코드<br/>동기화 상태·메시지]
        CL[클라이언트 코드<br/>입력·화면·방 API]
        SV[서버 코드<br/>전투 계산·내부 API]
    end
    CL --> CB[Windows 클라이언트 빌드<br/>GitHub CI]
    SH --> CB
    SH --> SB[Linux Dedicated Server 빌드]
    SV --> SB
    SB --> IMG[전투 서버 Docker 이미지]
    CB -- HTTP + Protobuf<br/>방·매칭 --> MS[N3_Server]
    CB -- Mirror KCP / UDP 7777 --> IMG
    IMG -- 내부 API<br/>x-internal-key --> MS
```

| 결과물 | 빌드 대상 | 만드는 곳 | 접속 설정 |
| --- | --- | --- | --- |
| 클라이언트 | Windows (Standalone) | GitHub CI, 개발자 PC | 빌드할 때 `local` / `cloud` 선택 |
| 전투 서버 | Linux Dedicated Server | 개발자 PC → Docker 이미지 (이후 CI) | 컨테이너 환경 변수로만 설정. 이미지는 하나 |

핵심 결정은 다음과 같습니다.

- **git 브랜치로 local / cloud를 나누지 않습니다.** 같은 커밋에서 빌드 인자만 바꿔 두 종류를 만듭니다. 브랜치로 나누면 코드가 갈라지고 병합 비용이 생깁니다.
- **전투 서버 이미지는 하나입니다.** local / cloud 차이는 컨테이너 환경 변수(메인 서버 주소, 내부 키)뿐입니다.
- **내부 키(`INTERNAL_API_KEY`)는 전투 서버 컨테이너 환경 변수에만 있습니다.** 클라이언트 빌드, 설정 파일, 저장소, 이 문서 어디에도 값을 넣지 않습니다.

## 2. 폴더 규칙

GRAFTWAKE는 N3_Server와 **같은 상위 폴더 아래**에 둡니다. 상대 경로 `../GRAFTWAKE`, `../N3_Server`로 서로를 참조합니다.

```text
N3_project/
├─ N3_Server/      ← 메인 서버 (이 저장소)
└─ GRAFTWAKE/      ← Unity 클라이언트 + 전투 서버 (README의 N3_Client, N3_BattleServer 역할)
```

README와 [SETUP.md](SETUP.md)의 폴더 구조도 이 기준으로 적혀 있습니다 (2026-12-07 수정).

## 3. 코드 경계: 서버 코드와 클라이언트 코드

### 3.1 어셈블리(asmdef) 구성

GRAFTWAKE의 `Assets/3.Script` 아래를 어셈블리 단위로 나눕니다.

2026-12-07: Protocol, Shared, Client, Server 네 어셈블리와 에디터 전용 N3.Editor(콘텐츠 변환, 네임스페이스 `N3.EditorTools`)를 만들었습니다. 하위 폴더는 코드가 생길 때 만듭니다 (빈 폴더는 git에 올라가지 않아 meta 파일 경고가 납니다).

```text
Assets/3.Script/
├─ Protocol/            N3.Protocol.asmdef     Protobuf 생성 코드 (자동 생성, 직접 수정 금지)
│  └─ Generated/
├─ Shared/              N3.Shared.asmdef       양쪽 공용
│  ├─ Network/            Mirror 메시지 구조체, NetworkBehaviour(동기화 상태만)
│  └─ Config/             접속 설정 형식
├─ Client/              N3.Client.asmdef       클라이언트 전용
│  ├─ MainServer/         방·초대 API 호출 (HTTP + Protobuf)
│  ├─ Battle/             입력 전송, 받은 상태 표시
│  └─ UI/
└─ Server/              N3.Server.asmdef       전투 서버 전용
   ├─ Bootstrap/          서버 시작, 환경 변수 읽기
   ├─ MainServer/         내부 API 호출 (/internal/battles/*)
   └─ Battle/             전투 계산, 결과 판정
```

| 어셈블리 | 참조 | Define Constraints | 들어가는 빌드 |
| --- | --- | --- | --- |
| N3.Protocol | Google.Protobuf.dll | 없음 | 양쪽 |
| N3.Shared | Mirror, N3.Protocol | 없음 | 양쪽 |
| N3.Client | Mirror, N3.Shared, N3.Protocol, Unity.InputSystem | `!UNITY_SERVER` | 클라이언트, 에디터 |
| N3.Server | Mirror, N3.Shared, N3.Protocol | `UNITY_SERVER \|\| UNITY_EDITOR` | 전투 서버, 에디터 |

- `UNITY_SERVER`는 빌드 대상을 **Dedicated Server**로 고르면 Unity가 자동으로 정의합니다. 직접 Scripting Define에 넣지 않습니다.
  - 에디터의 활성 빌드 대상을 Dedicated Server로 바꾸면 에디터에서도 `UNITY_SERVER`가 정의되어 Client 어셈블리가 빠집니다. 평소에는 Windows를 활성 대상으로 두고, 서버 빌드는 빌드 스크립트로 합니다.
- 세 어셈블리 모두 `autoReferenced: false`입니다. 기본 어셈블리(`Assembly-CSharp`)에 스크립트를 두지 않고 모두 이 어셈블리 안에 둡니다.
- 에디터에서는 두 어셈블리가 모두 컴파일되므로 호스트 모드(서버+클라이언트 한 번에)로 바로 테스트할 수 있습니다.
- 참조 방향은 `Client → Shared`, `Server → Shared`만 허용합니다. **Shared는 Client나 Server를 참조하지 않고, Client와 Server는 서로를 참조하지 않습니다.**
  - 에디터에서는 두 어셈블리가 함께 있어서 잘못된 참조가 컴파일될 수도 있습니다. asmdef 참조 목록에 넣지 않으면 막히고, 넣었더라도 CI 클라이언트 빌드에서 실패하므로 그때 발견됩니다.

### 3.2 무엇을 어디에 두는가

| 내용 | 위치 | 이유 |
| --- | --- | --- |
| Mirror 메시지(`NetworkMessage`) 구조체 | Shared | 양쪽이 같은 형식으로 직렬화해야 함 |
| `NetworkBehaviour`와 `SyncVar` 등 동기화 상태 | Shared | Mirror는 양쪽 프리팹의 NetworkBehaviour 구성이 같아야 함 |
| 전투 계산, 피해 판정, 승패 결정, 전투 난수 | Server | 규칙 3: 전투 계산은 전투 서버만 |
| 맵 원본(`MapDefinition`) 보관, 숨길 정보 판단 | Server | 규칙 2: 전투 서버가 맵의 권한자 |
| 내부 API 호출, 내부 키 | Server | 클라이언트 빌드에 들어가면 안 됨 |
| 방·초대 API 호출, UI, 입력, 연출 | Client | 서버 빌드에 불필요 |

**NetworkBehaviour에 전투 계산을 넣지 않습니다.** Shared의 NetworkBehaviour는 동기화할 값과 클라이언트 표시용 콜백만 가집니다. `[Server]` 속성을 붙여도 코드 자체는 클라이언트 빌드에 들어가므로, 계산 코드는 Server 어셈블리의 일반 클래스에 두고 그 클래스가 NetworkBehaviour의 값을 바꿉니다.

```mermaid
flowchart LR
    IN[클라이언트 입력<br/>Command 메시지] --> SIM[Server: 전투 계산]
    SIM -->|값 변경| NB[Shared: NetworkBehaviour<br/>SyncVar]
    NB -->|Mirror 동기화| VIEW[Client: 화면 표시]
```

Server 어셈블리 코드는 Shared에서 직접 부를 수 없으므로 서버 시작 시 Server 쪽이 스스로 등록합니다 (예: `[RuntimeInitializeOnLoadMethod]`에서 메시지 핸들러 등록, 서버 전용 관리 객체 생성). 네트워크 프리팹에 Server 어셈블리 컴포넌트를 직접 붙이지 않습니다. 붙이면 클라이언트 빌드에서 '스크립트 없음' 경고가 납니다.

### 3.3 씬과 시작 방식 (방마다 씬 하나)

- 시작 씬 하나에 `NetworkManager`(KCP Transport, 포트 7777)를 둡니다. 서버와 클라이언트가 같은 씬을 씁니다.
- **전투 서버 하나가 여러 방을 동시에 맡습니다** (2026-12-07 결정). 전투 서버를 여러 개 띄워 관리하려면 쿠버네티스 수준의 배포 체계가 필요하므로 당분간 하지 않습니다.
  - 운영 기준: 현재는 **동시 10방 이하**로 운영합니다. 코드에서 강제하는 상한은 아니고 지금 상황의 기준입니다. 설정 값으로 두고 넘으면 경고 로그만 남깁니다.
  - 서버는 방마다 전투 씬을 Additive로 따로 불러오고(`LocalPhysicsMode.Physics3D`로 물리도 방마다 분리), 플레이어 연결을 그 방의 씬으로 옮깁니다.
  - `SceneInterestManagement`로 같은 씬(같은 방)의 객체만 그 방 플레이어에게 동기화합니다. 다른 방의 상태는 클라이언트에 보내지 않습니다.
  - 전투 계산, 난수, 전투 시간은 방마다 따로 가집니다. 방 사이에 공유하는 전역 상태(정적 변수 등)를 두지 않습니다.
  - 전투가 끝나 결과 보고가 끝나면 그 방의 씬을 내립니다.
- 서버 빌드: Server 어셈블리의 시작 코드가 환경 변수를 읽고 `StartServer()`를 호출합니다. `NetworkManager.headlessStartMode`의 자동 시작에 맡기지 않습니다. 설정 검증(내부 키 누락 등)을 먼저 하고 실패하면 종료 코드 1로 끝내기 위함입니다.
- 클라이언트 빌드: 방이 `ROOM_STATE_STARTED`가 된 뒤에만 `StartClient()`를 호출합니다.

## 4. 접속 설정: local / cloud

### 4.1 클라이언트 접속 설정 (2026-12-07 구현)

접속 설정은 `.proto` 메시지 `n3.v1.NetworkProfile`(`proto/n3/v1/build.proto`)이고, 다른 콘텐츠와 같이 JSON으로 작업합니다 ([6장](#6-protobuf와-콘텐츠-데이터)).

```text
GRAFTWAKE/Content/n3.v1.NetworkProfile/
├─ local.json     내 PC의 로컬 Docker (localhost:3000, 127.0.0.1:7777)
├─ team.json      다른 작업자가 개발자 PC의 로컬 Docker로 접속 (192.168.1.34:3000, :7777)
└─ cloud.json     클라우드 (주소 미정이라 비어 있음 → cloud 빌드는 실패함)
```

```json
{
  "mainServerUrl": "http://localhost:3000",
  "battleServerHost": "127.0.0.1",
  "battleServerPort": 7777
}
```

| 필드 | 의미 | 검사 |
| --- | --- | --- |
| `mainServerUrl` | 메인 서버 HTTP 주소 | http(s) 주소. cloud는 `https://` 필수 |
| `battleServerHost` | 전투 서버 주소 | 비어 있으면 안 됨. 배정 방식은 [8장](#8-미정-사항과-후속-작업) |
| `battleServerPort` | 전투 서버 KCP(UDP) 포트 | 1~65535 |

- 비밀 값은 넣지 않습니다. 플레이어가 볼 수 있다고 가정합니다.
- 어떤 설정을 쓸지는 빌드 정보(`n3.v1.BuildInfo`)가 정합니다. 빌드 스크립트가 `StreamingAssets/BuildInfo.pb`에 버전, 대상(client/server), 접속 설정 이름을 기록합니다.
- 코드: `NetworkProfiles.LoadActive()` (Shared/Config). 에디터 플레이는 항상 `local`을 씁니다.
- 설정 파일이 없거나 검사에 실패하면 예외를 냅니다. 기본 주소로 조용히 대체하지 않습니다. 빌드 스크립트가 빌드 전에 같은 검사를 하므로 잘못된 설정은 빌드 단계에서 막힙니다.
- 빌드에는 바이너리로 변환되어 들어가므로 빌드 후 주소를 파일로 고칠 수 없습니다. 다른 주소가 필요하면 설정 파일을 고쳐 다시 빌드합니다.

### 4.2 빌드 스크립트 (2026-12-07 구현)

`Assets/3.Script/Editor/Build/N3Build.cs`

| 실행 방법 | 내용 |
| --- | --- |
| 메뉴 **N3 > 빌드 > 클라이언트 (local)** | Windows 클라이언트, 로컬 서버 접속 → `Builds/Client-local/GRAFTWAKE.exe` |
| 메뉴 **N3 > 빌드 > 클라이언트 (team: 개발자 PC Docker)** | Windows 클라이언트, 개발자 PC 접속 → `Builds/Client-team/GRAFTWAKE.exe` (다른 작업자에게 전달) |
| 메뉴 **N3 > 빌드 > 클라이언트 (cloud)** | Windows 클라이언트, 클라우드 접속 → `Builds/Client-cloud/GRAFTWAKE.exe` |
| 메뉴 **N3 > 빌드 > 전투 서버 (Linux)** | Linux Dedicated Server → `Builds/Server/GRAFTWAKEServer.x86_64` |
| 명령줄·CI | `-executeMethod N3.EditorTools.N3Build.BuildFromCommandLine` + 아래 인자 |

```text
-n3Target client|server     (기본 client)
-n3Network local|team|cloud (client에서만 사용, 기본 local)
-n3Version <버전>            (기본 local-<날짜>-<시각>, CI는 0.1.<빌드 번호> 예정)
-n3Output <실행 파일 경로>    (기본 위 표의 Builds/ 경로)
```

명령줄 빌드는 Unity 인자 `-buildTarget`도 함께 넣습니다 (2026-12-14). 에디터가 빌드할 플랫폼의 스크립트로 열려야 하기 때문입니다.

```sh
# 클라이언트
Unity.exe -batchmode -quit -projectPath <GRAFTWAKE> -buildTarget Win64 -standaloneBuildSubtarget Player   -executeMethod N3.EditorTools.N3Build.BuildFromCommandLine -n3Target client -n3Network local -logFile <로그>
# 전투 서버
Unity.exe -batchmode -quit -projectPath <GRAFTWAKE> -buildTarget Linux64 -standaloneBuildSubtarget Server   -executeMethod N3.EditorTools.N3Build.BuildFromCommandLine -n3Target server -logFile <로그>
```

- 씬은 에디터의 Build Profiles Scene List가 아니라 **커밋된 목록 파일**을 씁니다 (2026-12-08). Scene List가 저장되는 `ProjectSettings/EditorBuildSettings.asset`은 git에서 빠져 있어서, 그 목록을 쓰면 작업자마다 결과가 다르고 CI는 씬이 없어 빌드가 실패합니다.
  - 클라이언트: GRAFTWAKE `Content/n3.v1.BuildScenes/client.json` (첫 번째가 시작 씬)
  - 전투 서버: `Content/n3.v1.BuildScenes/server.json` = `Assets/1.Scene/ServerBoot.unity` 하나. 방마다 쓰는 씬은 코드가 실행 중에 만듭니다.
  - 목록에 있는 씬이 프로젝트에 없으면 빌드가 실패하고 빠진 경로를 알려 줍니다.
- 빌드 동안만 `PlayerSettings.bundleVersion`을 바꾸고 끝나면 되돌립니다. `BuildInfo.pb`와 콘텐츠 변환 결과도 빌드 후 지웁니다.
- Unity 기본 Build 버튼으로 빌드하면 빌드 정보가 없어 실행할 수 없는 결과물이 나오므로, 이 스크립트를 거치지 않은 빌드는 실패시킵니다.
- 명령줄 빌드는 성공하면 종료 코드 0, 실패하면 1로 Unity를 끝냅니다.
- 어느 서버용인지는 버전 문자열이 아니라 `BuildInfo.network_profile`로 구분합니다.
- 빌드하면 Unity가 빌드와 상관없는 설정 파일을 바꿔 둘 수 있습니다. 커밋 전에 되돌립니다.
  - `UnityConnectSettings.asset`(`m_Enabled` 0→1), `ShaderGraphSettings.asset`(줄바꿈만), URP 설정(`Assets/2.Model/PIpeLine/Settings/*`)의 셰이더 사전 필터 값, `GraphicsSettings.asset`
  - `ProjectSettings.asset`의 `bundleVersion`은 빌드 스크립트가 빌드 후 되돌려 저장합니다.
- 전투 서버(Linux Dedicated Server)를 빌드하면 Unity가 에디터의 활성 플랫폼을 서버로 바꿔 둡니다. 그러면 에디터에서도 `UNITY_SERVER`가 정의되어 Client 어셈블리가 빠지므로, 메뉴 빌드는 빌드 후 원래 플랫폼으로 되돌립니다. 명령줄 빌드는 시간 때문에 되돌리지 않습니다.
- 에디터가 서버 플랫폼인 채로 클라이언트를 빌드하면 빌드는 성공해도 씬의 UI 스크립트 연결이 모두 빠집니다 (2026-12-14 발견). 그래서 클라이언트 빌드 전에 에디터에 `N3.Client` 어셈블리가 있는지 확인하고, 없으면 빌드하지 않습니다.
  - 명령줄: 실패(종료 코드 1)하고 `-buildTarget Win64 -standaloneBuildSubtarget Player`를 넣으라고 알림
  - 메뉴: Windows로 전환한 뒤, 컴파일이 끝나면 다시 빌드하라고 알림 (전환 뒤 스크립트를 다시 불러와야 해서 같은 호출 안에서 이어서 빌드할 수 없음)
- 에디터를 열 때 서버 플랫폼으로 남아 있으면 세션마다 한 번 경고하고 Windows로 전환할지 묻습니다 (`N3PlatformCheck`).

### 4.3 전투 서버 설정 (환경 변수)

전투 서버는 설정 파일 없이 환경 변수만 읽습니다. 이름은 N3_Server와 맞춰 compose의 같은 값을 그대로 넘길 수 있게 합니다.

| 변수 | 필수 | 예 (local compose) | 설명 |
| --- | --- | --- | --- |
| `MAIN_SERVER_URL` | 예 | `http://server:3001` | 메인 서버 **내부 API 포트** 주소 (공개 포트 3000에는 `/internal`이 없음) |
| `INTERNAL_API_KEY` | 예 | compose의 개발용 기본값 | `x-internal-key` 헤더 값. 비어 있으면 시작하지 않음 |
| `BATTLE_TICKET_PUBLIC_KEYS` | 예 | `.env` (`npm run keys:battle-ticket`) | 입장권 확인 공개키 `<key_id>:<base64>[,...]`. 비어 있거나 형식이 틀리면 시작하지 않음 |
| `BATTLE_PORT` | 아니오 | `7777` | KCP(UDP) 포트 |
| `BATTLE_ROOM_WARN` | 아니오 | `10` | 동시 방 수가 이 값을 넘으면 경고 로그. 입장을 막지는 않음 |

## 5. N3_Server 연결 흐름

README 그림의 ④~⑩을 전투 서버 쪽에서 자세히 적은 것입니다.

```mermaid
sequenceDiagram
    participant C as 클라이언트 (A, B)
    participant B as 전투 서버
    participant M as N3_Server
    Note over M: 방장 /rooms/start: 시드 생성, 모든 스테이지 맵 확정
    M->>B: POST /battles/setup (7780)<br/>BattleSetup{room_id, player_ids, room_no, seed, map_data, map_sha256, player_info, monster_info, stage(첫 스테이지 맵 전부)}
    B->>B: sha256·명단·시드·맵 확인 후 방 준비
    B-->>M: BattleSetupAck{room_id, map_sha256}
    M->>M: ack 가 보낸 값과 같으면 STARTED (아니면 재시도, 끝내 실패하면 503·WAITING)
    C->>M: /rooms/mine 폴링
    M-->>C: Room STARTED (맵 없음)
    C->>B: Mirror 접속 (KCP)
    C->>B: JoinBattle{ticket}
    opt 전투 서버가 모르는 방 (재시작 등, 예비 경로)
        B->>M: POST /internal/battles/setup<br/>BattleSetupRequest{room_id}
        M-->>B: 같은 BattleSetup (같은 확인, 틀리면 한 번 더 받음)
    end
    B->>B: player_id가 player_ids에 있는지 확인
    B-->>C: 입장 수락 또는 거절 후 끊기
    Note over B: 참가자 전원 접속 대기
    B-->>C: BattleStart{map_data, map_sha256, ...}
    C->>C: 맵 확인 → 맵에 맞는 전투 씬 준비 (실패 시 5초 동안 다시 시도)
    C->>B: BattleReady{ok, reason}
    alt 모두 ok
        Note over B: 전투 시작 (이동 계산·스냅샷)
    else 하나라도 실패, 또는 30초 안에 응답 없음
        B-->>C: BattleEnd{reason: "맵 로드 실패: ..."}
        B->>M: POST /internal/battles/abort<br/>BattleAbort{room_id, LOAD_FAILED, detail}
        M-->>B: 204 (방 삭제, 전적 없음)
        Note over B: 방 닫기
    end
    loop 전투
        C->>B: 입력 (Command)
        B-->>C: 상태 동기화
    end
    B->>M: POST /internal/battles/result<br/>BattleResult{room_id, winner_ids}
    M-->>B: 204
    B-->>C: 전투 종료 알림 후 연결 종료
```

### 5.0 구현 위치 (2026-12-07)

| 역할 | 파일 (GRAFTWAKE `Assets/3.Script/`) |
| --- | --- |
| 메시지 정의 | N3_Server `proto/n3/v1/battle.proto` (JoinBattleRequest/Response, BattleStart, BattleReady, BattleEnd) |
| Mirror 메시지(Protobuf 바이트 본문), NetworkManager 생성 | `Shared/Network/BattleNetwork.cs` |
| 환경 변수 | `Server/ServerSettings.cs` |
| 내부 API (HttpClient) | `Server/MainServerApi.cs` |
| 방 관리, 입장, 끊김, 결과 보고 | `Server/BattleServer.cs`, `Server/BattleRoom.cs` |
| 입장 확인 | `Server/ServerBattleAuthenticator.cs` |
| 서버 시작 (Dedicated Server 빌드에서만) | `Server/ServerNetworkManager.cs`의 `BattleServerBootstrap` |
| 클라이언트 접속·재접속 | `Client/Battle/BattleClient.cs` |
| 임시 접속 테스트 창 (cloud 빌드 제외, 로비 UI 후 삭제) | `Client/Battle/BattleConnectTester.cs` |
| 테스트용 시작된 방 만들기 | N3_Server `npm run dev:room` |

- 전투 결과는 `BattleServer.FinishAsync(room, winnerIds)`로 보고합니다. 전투 계산 코드가 생기면 여기서 호출합니다.
- 아직 없는 것: 전투 계산, 플레이어 객체 생성, 처음 전원 접속 대기 시간 제한.

### 5.1 입장 (Mirror Authenticator)

- 클라이언트는 전투 서버에 접속(재접속 포함)할 때마다 메인 서버 `POST /rooms/battle-ticket`(로그인 토큰 필요)으로 **입장권**을 새로 받아 `JoinBattleRequest{ticket}`으로 보냅니다.
- 입장권(`proto/n3/v1/ticket.proto`)은 메인 서버가 Ed25519로 서명한 `BattleTicketPayload{audience, room_id, player_id, issued_at_ms, expires_at_ms, ticket_id}`입니다. 60초 유효, 1회용.
- 전투 서버(`BattleTicketVerifier`)는 다음 순서로 확인하고, 하나라도 틀리면 `INVALID_TICKET`으로 거절합니다. **메인 서버는 서명이 맞은 뒤에만 부릅니다** (위조 요청이 메인 서버 부하로 이어지지 않게).
  1. `key_id`에 맞는 공개키로 서명 확인 (받은 payload 바이트 그대로)
  2. `audience == "n3-battle"`, 필수 값, 유효 기간 5분 이하
  3. 만료·발급 시각 (서버 사이 시계 차이 30초 허용)
  4. `ticket_id`를 이미 썼는지 (만료될 때까지 기억)
- 연결 보호: 접속 후 10초 안에 입장이 끝나지 않으면 끊습니다 (클라이언트가 입장권을 받는 시간 포함). 입장 요청은 1024바이트까지, 한 연결에서 한 번씩만 처리합니다 (처리 중에 또 온 요청은 무시).
- 그다음 방이 준비돼 있는지 봅니다. 보통은 방 시작 때 메인 서버가 밀어 넣어 이미 있습니다. 없으면(전투 서버 재시작 등) 방마다 처음 한 번 `/internal/battles/setup`으로 가져옵니다.
- 입장권의 `player_id`가 `player_ids`에 없거나, 이미 같은 `player_id`가 접속해 있으면 거절합니다. 클라이언트가 보낸 아이디는 따로 믿지 않습니다.
- **2인 전용**: 한 방에는 메인 서버 명단의 두 사람만 들어옵니다. 명단이 정확히 2명(빈 아이디·중복 없음)이 아니면 전투 서버는 방을 만들지 않고 거절합니다 (`BattleRoom.Capacity`). 메인 서버도 2명이 찬 방의 입장(400), 시작된 방의 입장(404), 참가자가 아닌 사람의 입장권 요청(404)을 막습니다.
- 전투 서버에는 공개키만 있습니다. 비밀키(`BATTLE_TICKET_SIGNING_KEY`)는 메인 서버에만 있어 전투 서버가 털려도 입장권을 만들 수 없습니다. Ed25519 확인은 Mirror에 포함된 BouncyCastle(`Mirror.BouncyCastle.Cryptography.dll`)을 씁니다.
- 키 교체: 새 키를 만들어 전투 서버 `BATTLE_TICKET_PUBLIC_KEYS`에 쉼표로 추가 → 메인 서버 `BATTLE_TICKET_SIGNING_KEY`를 새 키로 → 1분 뒤 예전 공개키 제거.

### 5.2 내부 API 호출 규칙

> 밀어 넣기의 설계 이유, 전투 담당자가 쓰는 값, 테스트 가이드: [BATTLE_SETUP_PUSH.md](BATTLE_SETUP_PUSH.md)

모든 요청은 `POST`, 본문은 Protobuf 바이너리, `content-type: application/x-protobuf`, 헤더 `x-internal-key`입니다.

**메인 서버 → 전투 서버: 전투 정보 밀어 넣기** (`POST /battles/setup`, 전투 서버 `Server/SetupReceiver.cs`, 메인 서버 `src/battle/setupPush.ts`)

전투 서버가 확인하는 것 (`Server/BattleSetupCheck.cs`): `sha256(map_data) == map_sha256`, `map_data`가 `MapDefinition`으로 읽히고 `map_id`가 있음, 명단이 서로 다른 2명, `seed != 0`, `room_id` 있음.

| 전투 서버 응답 | 언제 | 메인 서버 동작 |
| --- | --- | --- |
| 200 `BattleSetupAck` | 확인 통과, 방 준비 (같은 내용 재전송도 200) | ack 의 `room_id`·`map_sha256`이 보낸 값과 같으면 STARTED. 다르면 전달 중 손상으로 보고 재시도 |
| 400 | 본문이 `BattleSetup`이 아님, 위 확인 실패 | 재시도하지 않음. 503, 방은 WAITING |
| 401 | 내부 키 없음/다름 | 재시도하지 않음 (설정 오류 로그). 503 |
| 409 | 같은 방이 다른 내용으로 이미 진행 중 (누가 입장함) | 재시도하지 않음. 503 |
| 413 | 본문이 너무 큼 (맵 512KB 초과) | 재시도하지 않음. 503 |
| 429, 5xx, 연결 실패, 1.5초 안에 응답 없음 | | 0.3초, 1초 뒤 재시도 (모두 3번, 최악 약 6초). 끝내 실패하면 503 |

- 같은 방을 다른 내용으로 다시 받았는데 아직 아무도 들어오지 않았으면 새 내용으로 바꿉니다 (메인 서버 실패 → 방장이 다시 시작 → 새 시드).
- 메인 서버에 `BATTLE_SERVER_URL`이 비어 있으면 밀어 넣지 않습니다 (전투 서버 없는 개발). 이때는 아래 예비 경로만 씁니다.

**전투 서버 → 메인 서버**

| 호출 | 응답 | 전투 서버 동작 |
| --- | --- | --- |
| setup (예비) | 200 `BattleSetup` | 위와 같은 확인. 틀리면 한 번 더 받고, 그래도 틀리면 입장 거절(SERVER_ERROR). 맞으면 방 준비 후 입장 확인 진행 |
| setup (예비) | 200 인데 읽을 수 없음 | 연결 실패와 같이 재시도 |
| setup | 404 | 시작된 방이 아님(없거나 1시간 경과). 입장 거절 |
| setup | 401 | 서버 설정 오류. 오류 로그 남기고 입장 거절 (재시도하지 않음) |
| setup | 5xx, 연결 실패 | 짧은 간격으로 몇 번 재시도, 계속 실패하면 입장 거절 |
| stage | 200 `StageMaps` | 맵마다 해시·`map_id` 확인. 틀리면 다시 요청 ([BATTLE_STAGE_MAPS.md](BATTLE_STAGE_MAPS.md)) |
| stage | 400 | 이 방에 없는 `stage_id`. 재시도하지 않음 |
| result | 204 | 완료. 방 해제 |
| result | 409 | 이미 다른 결과가 저장됨. 오류 로그만 남기고 재시도하지 않음 |
| result | 404 | 방이 이미 정리됨(시작 후 1시간 경과 등). 오류 로그 |
| result | 5xx, 연결 실패, 응답 없음 | **같은 내용으로** 1초 제한·최대 3회(약 3초) 재시도. 메인 서버가 같은 결과 재전송을 204로 처리하므로 안전. 3회 모두 실패하면 오류 로그를 남기고 방 해제 |
| abort | 204 | 완료. 방 해제 (이미 정리된 방도 204) |
| abort | 5xx, 연결 실패, 응답 없음 | result와 같이 1초 제한·최대 3회 재시도. 모두 실패하면 오류 로그를 남기고 방 해제 (메인 서버 방은 1시간 뒤 정리) |

- **전투 무산 보고 (abort, 2026-12-14)**: 결과 없이 끝난 전투(맵 로드 실패·준비 응답 없음 `LOAD_FAILED`, 전원 이탈 `ALL_LEFT`)도 메인 서버에 알립니다.
  메인 서버는 전적을 남기지 않고 시작된 방만 지웁니다. 알리지 않으면 메인 서버가 그 방을 1시간 동안 "전투 중"으로 들고 있습니다.
  준비 응답(BattleReady)은 전투 서버가 판단하는 일이라 클라이언트 → 전투 서버로 바로 받고, 메인 서버에는 결과(result) 또는 무산(abort)만 알립니다.

- 맵은 메인 서버가 보낸 바이트(`BattleSetup`의 `map_data`·`stage`, `StageMaps`)로만 받습니다. 시드로 맵을 다시 만들지 않습니다 (규칙 2).
- 판 안의 무작위 요소는 `BattleSetup.seed`로 시작한 `BattleRoom.Random`으로 정합니다 (같은 시드면 같은 순서, 버그 재현용).
- 전투는 시작 후 1시간 안에 끝나야 합니다. 넘기면 메인 서버가 방을 지워 결과 보고가 404가 됩니다.

### 5.3 맵 전달

- 맵 구조는 `MapDefinition`(`proto/n3/v1/map.proto`, 2026-12-11 확정 기획 JSON 기준)입니다. 기획 원본은 `content/n3.v1.MapDefinition/*.json`(그 메시지의 JSON 형태)이고, 없는 키·틀린 형식이 있으면 메인 서버가 시작되지 않습니다.
- 전투 서버의 맵 사용: `BattleRoom.Map`(읽은 `MapDefinition`), `BattleRoom.Setup.RoomNo`/`Seed`, `BattleRoom.Random`. 전투 담당은 이것으로 맵 구성과 웨이브 진행을 만듭니다.
- 클라이언트에는 `BattleStart.map_data`/`map_sha256`으로 같은 바이트를 보내고, 클라이언트도 해시를 확인합니다 (`BattleClient.LatestMap`). 숨길 정보가 생기면 그때 클라이언트용 메시지를 따로 정합니다.
- `map.proto` 내용은 기획 후 확정이므로 맵 메시지 형식도 그때 정합니다.

#### 맵·씬 준비 확인 (BattleReady, 2026-12-14)

| 단계 | 클라이언트 | 전투 서버 |
| --- | --- | --- |
| 전원 접속 | | `Loading`: BattleStart를 보내고 준비 응답을 기다림 (최대 30초) |
| 맵 데이터 확인 실패 (해시·파싱·map_id) | 같은 데이터라 다시 시도하지 않고 바로 `BattleReady{ok=false}` | 방 닫기 |
| 전투 씬 준비 | 실패하면 5초 동안 1초 간격으로 다시 시도. 결과를 `BattleReady`로 알림 (`SceneFlow`) | 모두 ok면 `InBattle` (이동 계산·스냅샷 시작) |
| 실패·응답 없음 | 실패를 알린 뒤 3초 안에 BattleEnd가 오지 않으면 스스로 닫음 | 경고 로그 `맵 로드 실패: 방·맵·사유`, 모두에게 `BattleEnd{reason}`, 메인 서버에 무산 보고(`abort`, 최소 1초 대기) 후 방 닫기. 협동 게임이라 전적 없음 |
| 재접속 | BattleStart를 다시 받으면 씬은 그대로 두고 `BattleReady{ok=true}`를 다시 보냄 | 준비 중이면 새 연결의 준비를 다시 기다림, 전투 중이면 기록만 |

### 5.4 끊김 (임시 규칙)

기획과 확정하기 전까지 쓰는 **임시 값**입니다 (2026-12-07). 값은 코드에 흩어 두지 않고 설정 한 곳에 둡니다.

| 항목 | 임시 값 | 동작 |
| --- | --- | --- |
| 재접속 대기 | 5초 | 연결이 끊기면 전투 서버가 그 플레이어 자리를 5초 동안 비워 둡니다. 그 안에 같은 `room_id`, `player_id`로 다시 들어오면 이어서 진행합니다 |
| 재접속 횟수 | 3회 | 한 전투에서 플레이어마다 최대 3번까지 재접속을 받습니다. 클라이언트도 끊기면 자동으로 최대 3번 다시 시도합니다 |

- 5초 안에 돌아오지 못하거나 4번째로 끊기면 그 플레이어는 이탈로 처리합니다.
- 모두 이탈하면 경고 로그 `전투 미완료(전원 이탈)`를 남기고 메인 서버에 무산(`abort`, `ALL_LEFT`)을 알린 뒤 방을 닫습니다. 협동 게임이라 승패·무승부 결과(전적)는 남기지 않습니다 (2026-12-14 결정).
- 대기 중에도 전투를 멈출지(일시정지) 계속 진행할지도 기획 확정 후 정합니다.
- 클라이언트는 전투가 끝나거나 연결이 끊기면 로비로 돌아가 `/rooms/mine` 또는 `/invites/list` 폴링을 재개합니다.

### 5.5 이동 동기화 (서버 권한, 임시 규칙)

2026-12-09 추가. 패킷은 `battle.proto`의 `PlayerInput`, `BattleSnapshot`이고 Mirror 비신뢰 채널로 보냅니다.

```text
클라이언트 ── PlayerInput(이동 방향, 초당 20회) ──▶ 전투 서버: 방 슬롯에 입력 저장 (길이 1 이하로 자름)
                                                   고정 스텝(초당 30)마다 위치 = 위치 + 방향 × 속도 × 스텝 시간
클라이언트 ◀── BattleSnapshot(방 안 전원 위치, 초당 20회) ── 전투 서버
클라이언트: 스냅샷 위치로 보간해 그림 (자기 위치도 서버 값을 따름)
```

| 항목 | 임시 값 | 확정 시 옮길 곳 |
| --- | --- | --- |
| 이동 속도 | 6 m/s | 캐릭터 데이터 |
| 스폰 위치 | 기준점에서 X축 2m 간격 | 스테이지 데이터 |
| 좌표 기준점 | 클라이언트 씬의 테스트 큐브 위치 | 스테이지 데이터 |

- 동기화 범위: 스냅샷·전투 시작·전투 종료는 그 방 두 사람의 연결에만 보냅니다. 서버 전체에 보내는 메시지는 없고, 방마다 씬이 따로라(SceneInterestManagement) 다른 방 객체도 보이지 않습니다. 입력은 보낸 사람 자신의 슬롯에만 반영됩니다.
- 입력 검사: 64바이트 넘는 메시지, NaN·무한대 값은 버립니다. 연결마다 초당 40개(클라이언트 전송의 두 배)까지만 받고 나머지는 버립니다.
- 입력 순서 (2026-12-14): `PlayerInput.seq`(optional uint32)를 연결마다 순환 비교해 늦게 온 것·중복은 버립니다. 값 검사를 통과한 입력만 seq를 기록합니다. 새 연결(재접속 포함)을 받으면 처음부터 받습니다. seq 없는 예전 입력은 그 연결에서 seq 있는 입력이 오기 전까지만 받습니다.
- tick (2026-12-14): 서버는 방마다 초당 30 고정 스텝으로 계산하고, 스냅샷 `tick`은 마지막으로 계산한 스텝 번호입니다 (전송 횟수 아님). 스냅샷은 그대로 초당 20회라 tick이 1~2씩 늘 수 있습니다. 고정 스텝만으로 결정적 재현을 보장하지는 않습니다.
- 서버에는 아직 스테이지 지형이 없어 충돌 없이 이동만 계산합니다.
- 클라이언트 예측(입력 즉시 반영)은 없습니다. 지연이 체감되면 예측·보정을 추가합니다.

## 6. Protobuf와 콘텐츠 데이터

**모든 데이터의 기반은 Protobuf**입니다 (2026-12-07 결정). 데이터 구조는 `.proto`에 정의하고, JSON은 콘텐츠 작업(맵·데이터 테이블 제작과 편집)에만 씁니다.

| 구분 | 포맷 |
| --- | --- |
| HTTP 통신 (방 API, 내부 API) | Protobuf 바이너리 |
| 직접 정의하는 Mirror 메시지 (입장, 맵 전달 등) | 본문을 Protobuf 바이트로 보냄 |
| Mirror 내장 실시간 동기화 (`SyncVar`, `NetworkTransform` 등) | **예외**: Mirror 자체 방식 |
| 콘텐츠 작업 | `.proto` 메시지의 JSON → 빌드 때 Protobuf 바이너리로 변환 |

### 6.1 C# 생성 코드 전달 (2026-12-07 구현)

1. N3_Server에서 `npm run proto`: `.proto` → TS(`src/generated`)와 C#(`generated/csharp/N3/Protocol/V1/*.cs`, 네임스페이스 `N3.Protocol.V1`) 생성
2. N3_Server에서 `npm run proto:client`: C# 파일을 `../GRAFTWAKE/Assets/3.Script/Protocol/Generated/`로 복사
   - 내용이 같은 파일은 건드리지 않고, 기존 `.meta`는 유지합니다 (Unity GUID 유지).
   - 더 이상 생성되지 않는 파일은 `.meta`와 함께 지웁니다.
3. GRAFTWAKE에서 복사된 파일을 커밋합니다. CI가 N3_Server 없이도 빌드되게 하기 위함입니다. 손으로 고치지 않습니다.

- 런타임: `Assets/Plugins/Protobuf/Google.Protobuf.dll` **3.36.2** (NuGet, netstandard2.0). 생성기 protoc 36.2(`package.json`의 `protocVersion`)와 맞춘 버전입니다. 생성기 버전을 올리면 dll도 같이 올립니다.
- 의존성: `System.Memory`는 Unity가 기본 제공합니다. `System.Runtime.CompilerServices.Unsafe`는 Unity가 제공하지 않아 같은 폴더에 4.5.3(netstandard2.0)을 넣었습니다. 없으면 Google.Protobuf가 로드되지 않고 이를 참조하는 N3 어셈블리도 모두 빠집니다.

### 6.2 콘텐츠: JSON으로 작업, 빌드 때 바이너리로 변환 (2026-12-07 구현)

```mermaid
flowchart LR
    J[GRAFTWAKE/Content/<br/>n3.v1.MapDefinition/stage_01_01.json] -->|에디터 플레이| E[ContentStore.Load<br/>JSON을 바로 읽음]
    J -->|빌드 직전 ContentBuilder| P[StreamingAssets/Content/<br/>n3.v1.MapDefinition/stage_01_01.pb]
    P -->|빌드 결과에서| R[ContentStore.Load<br/>바이너리를 읽음]
    P -.빌드 후 삭제.-> X[작업 폴더에 남기지 않음]
```

- 원본 위치: `GRAFTWAKE/Content/<메시지 전체 이름>/<이름>.json`. Assets 밖이라 JSON 자체는 빌드에 들어가지 않습니다. 작성 규칙은 `Content/README.md`.
- 빌드: `ContentBuilder`(`IPreprocessBuildWithReport`)가 모든 JSON을 해당 메시지로 읽어 `.pb`로 저장하고, 빌드가 끝나면 지웁니다. 클라이언트·전투 서버, 로컬·CI 빌드 모두 같은 단계를 거칩니다.
- 검사: `.proto`에 없는 필드, 잘못된 값, 메시지 이름이 아닌 폴더가 있으면 **빌드를 실패**시키고 파일 이름을 알려줍니다. Unity 메뉴 **N3 > 콘텐츠 > JSON 검사**로 빌드 없이 확인할 수 있습니다.
- 읽기: `ContentStore.Load<MapDefinition>("stage_01_01")`. 에디터에서는 JSON, 빌드에서는 `.pb`를 읽으므로 호출 코드는 같습니다.
- 메인 서버가 쓰는 기획 콘텐츠(맵·스테이지·웨이브 등)는 **N3_Server `content/`**에 같은 규칙으로 둡니다 (2026-12-08 결정). 메인 서버가 시작할 때 읽고 검사하며, 매칭 성공 시 가공해 `BattleSetup.map`으로 전투 서버에 보냅니다. 전투 서버는 이 데이터를 자기 빌드에 따로 두지 않습니다. 작성 규칙: N3_Server `content/README.md`.

## 7. 빌드와 Docker 배치

### 7.1 전투 서버 이미지

```text
GRAFTWAKE/
├─ Docker/BattleServer/Dockerfile
└─ Builds/Server/            ← Linux Dedicated Server 빌드 결과 (git 제외)
```

- Unity 빌드는 컨테이너 밖(개발자 PC 또는 CI)에서 하고, Dockerfile은 빌드 결과만 복사합니다. 컨테이너 안에서 Unity를 돌리려면 라이선스 처리가 필요하기 때문입니다.
- 개발자 PC에서 서버를 빌드하려면 Unity Hub에서 **Linux Build Support (Mono)**와 **Linux Dedicated Server Build Support** 모듈을 설치해야 합니다.
- 기반 이미지는 Ubuntu 최소 이미지에 `ca-certificates`만 추가하고, root가 아닌 사용자로 실행합니다. 7777/udp를 엽니다.
- 실행 인자: `-batchmode -nographics -logFile -` (로그를 표준 출력으로 보내 `docker logs`로 확인).

### 7.2 로컬 Docker 테스트 (2026-12-07 구현)

로컬 테스트는 대부분 이 방식으로 합니다. 메인 서버, MongoDB, 전투 서버를 모두 Docker에 띄우고, 클라이언트는 에디터나 local 빌드로 접속합니다.

```mermaid
flowchart LR
    U[Unity 메뉴<br/>N3 > 빌드 > 전투 서버 → 로컬 Docker] --> B[Builds/Server<br/>Linux 서버 빌드]
    B --> C[docker compose --profile battle up -d --build]
    C --> S[n3-server :3000]
    C --> M[n3-mongo :27018]
    C --> BT[n3-battle :7777/udp]
    CL[에디터 플레이 또는<br/>클라이언트 local 빌드] -->|localhost:3000| S
    CL -->|127.0.0.1:7777| BT
    BT -->|http://server:3001 내부 포트<br/>x-internal-key| S
```

| 방법 | 내용 |
| --- | --- |
| Unity 메뉴 **N3 > 빌드 > 전투 서버 → 로컬 Docker** | 전투 서버를 빌드한 뒤 N3_Server 폴더에서 `docker compose --profile battle up -d --build` 실행 |
| Unity 메뉴 **N3 > 빌드 > 로컬 Docker 중지** | `docker compose --profile battle down` (MongoDB 데이터 볼륨은 유지) |
| N3_Server에서 `npm run docker:battle` | 이미 있는 서버 빌드로 이미지만 다시 만들어 띄움 |
| 로그 | `docker logs -f n3-battle` |

- `battle` 서비스는 N3_Server `docker-compose.yml`에 **profile `battle`** 로 들어 있습니다. Unity 서버 빌드가 없는 사람(서버 개발자 등)이 평소처럼 `docker compose up`을 해도 영향이 없습니다.
- 이미지: `GRAFTWAKE/Docker/BattleServer/Dockerfile`, 빌드 컨텍스트는 `GRAFTWAKE/Builds/Server`. Burst 디버그 정보 폴더(`*_BurstDebugInformation_DoNotShip`)는 `Dockerfile.dockerignore`로 이미지에서 뺍니다.
- `INTERNAL_API_KEY`는 `server`와 같은 표현을 써서 두 서비스의 값이 항상 같습니다. 기본값이 없어 `.env`에 꼭 넣어야 합니다.
- 클라이언트의 `local` 접속 설정(`localhost:3000`, `127.0.0.1:7777`)이 이 구성과 맞습니다. Docker 없이 `npm run dev`로 메인 서버만 띄워도 주소는 같습니다.
- 전투 서버 시작 코드와 Docker 실행은 구현되어 있습니다. 현재 로컬 Docker 검증에서 `n3-server`는 `3000/tcp`, `n3-battle`은 `7777/udp`를 호스트에 공개하고, 두 클라이언트의 입장·전투 시작 로그까지 확인했습니다. 실제 전투 판정·AI·스폰·웨이브·보상 집계는 아직 구현 범위로 확인하지 않습니다.

### 7.2.1 다른 작업자가 내 로컬 Docker로 접속 (team)

```mermaid
flowchart LR
    T[다른 작업자 PC<br/>Client-team 빌드] -->|192.168.1.34:3000 TCP| S[개발자 PC Docker<br/>n3-server]
    T -->|192.168.1.34:7777 UDP| B[n3-battle]
    B --> S
```

1. 개발자 PC에서 로컬 Docker를 띄웁니다 (**N3 > 빌드 > 전투 서버 → 로컬 Docker**).
2. **N3 > 빌드 > 클라이언트 (team: 개발자 PC Docker)** 로 빌드해 `Builds/Client-team` 폴더를 전달합니다.
3. 테스트할 방은 `npm run dev:room`으로 만들고, 출력된 `room_id`와 플레이어 ID를 테스트 창에 넣습니다 (로비 UI 전까지 임시).

- `team.json`의 주소는 개발자 PC의 사내망 IP(2026-12-07 기준 192.168.1.34)입니다. IP는 공유기(DHCP)가 바꿀 수 있습니다. 바뀌면 `team.json`을 고쳐 다시 빌드합니다. 공유기에서 이 PC의 IP를 고정하면 편합니다.
- 같은 사내망(공유기)에 있어야 합니다. 밖에서 접속하려면 포트 포워딩이나 VPN(Tailscale 등)이 필요하며 별도로 정합니다.
- Windows 방화벽이 TCP 3000, UDP 7777 수신을 막으면 접속되지 않습니다. 현재는 Docker Desktop Backend 수신 허용 규칙(공용 네트워크)이 있습니다.
- 메인 서버 3000번(공개 API)만 사내망에 열립니다. 내부 API(3001)는 Docker 네트워크 안에서만 열려 사내망에서 호출할 수 없습니다. MongoDB(27018)도 이 PC에서만 접속됩니다.

#### 7.2.2 team 접속 진단

다른 작업자 PC에서 먼저 메인 서버의 TCP 경로를 확인합니다.

```powershell
Test-NetConnection 192.168.1.34 -Port 3000
```

- `TcpTestSucceeded : True`: 메인 서버 포트까지 도달합니다. 로그인 요청이 Docker 로그에 남는지 확인하고, 전투만 실패하면 UDP `7777`과 입장권 발급을 확인합니다.
- `False`: 개발자 PC의 실제 IPv4, `team.json`의 주소, Windows 방화벽, 두 PC가 같은 사내망인지 확인합니다.

HTTP 응답 지연을 분리해서 확인하려면 다음을 사용합니다.

```powershell
Measure-Command {
    Invoke-WebRequest http://192.168.1.34:3000/rooms -UseBasicParsing
}
```

`SceneFlow.EnterBattle`은 전투 서버에 연결하기 전에 전투 씬을 먼저 로드합니다. 전투 버튼 이후의 지연은 네트워크뿐 아니라 Unity 씬 로딩 시간도 포함할 수 있습니다. 메인 서버 로그인은 `MainServerClient`의 10초 HTTP timeout을 사용하며, 전투 서버 연결이 끊기면 최대 3회 재접속을 시도합니다.

로그 확인:

```powershell
docker compose logs -f --tail=0 server battle
```

로그에 `auth/login`이 없으면 클라이언트가 메인 서버까지 도달하지 않은 것이고, 로그인은 있지만 `rooms/battle-ticket` 또는 전투 서버의 `입장 요청`이 없으면 방 시작·입장권·UDP 경로를 순서대로 확인합니다.

### 7.3 cloud

- 전투 서버 운영 compose는 `docker-compose.battle.prod.yml`입니다 (2026-12-08). 메인 서버와 같은 VM이면 `docker-compose.prod.yml`과 함께 실행하고, 다른 VM이면 `MAIN_SERVER_URL`을 지정합니다 ([DEPLOYMENT.md](DEPLOYMENT.md)). 빌드 대신 GHCR 이미지(`BATTLE_IMAGE`)를 받아 실행하고, `INTERNAL_API_KEY`는 메인 서버와 같은 변수를 씁니다. 실행 절차는 [SETUP C](SETUP.md#c-클라우드-docker-배포).
- 클라우드 방화벽에서 UDP 7777을 엽니다. 메인 서버 3000은 지금처럼 HTTPS 앞단 뒤에 둡니다.
- 이미지 저장소는 GHCR입니다. VM 반영 자동화(CI → SSH)는 클라우드가 정해지면 추가합니다.

### 7.4 GitHub CI (2026-12-07 작성)

`GRAFTWAKE/.github/workflows/build.yml`. Actions 탭에서 **GRAFTWAKE 빌드**를 수동 실행합니다. Unity를 켜지 않고 서버·클라이언트를 만들 수 있습니다.

| 입력 | 값 |
| --- | --- |
| `target` | `client`(Windows 클라이언트) / `server`(전투 서버 Docker 이미지) / `both` |
| `network` | 클라이언트 접속 설정 `local` / `team` / `cloud` (server만 빌드할 때는 무시) |

```mermaid
flowchart LR
    R[Actions에서 실행] --> S{target}
    S -->|client| C[game-ci Windows 빌드<br/>-n3Target client -n3Network X] --> A[Artifact<br/>GRAFTWAKE-Client-X-버전<br/>7일 보관]
    S -->|server| L[game-ci Linux Dedicated Server 빌드<br/>-n3Target server] --> I[Docker 이미지 → GHCR<br/>ghcr.io/lkhwcf-arch/graftwake-battle]
    I --> P[내 PC: npm run docker:battle:pull]
```

- 버전: `0.1.<실행 번호>` (`-n3Version`).
- 시크릿: `UNITY_EMAIL`, `UNITY_PASSWORD`, `UNITY_LICENSE` (인귀와 같은 Unity 계정). 조직 시크릿으로 두 저장소에 공유할 수 있습니다. 없으면 첫 단계에서 이름을 알려주고 멈춥니다. GHCR 업로드는 자동 토큰(`GITHUB_TOKEN`)을 씁니다.
- game-ci 이미지: Unity 6.3은 `containerRegistryImageVersion: 4`. 서버는 `StandaloneLinux64`(linux-il2cpp 이미지)로 실행하며, 이 이미지에는 Linux Dedicated Server 모듈이 함께 설치됩니다 (game-ci docker 이미지 정의에서 확인).
- 이미지 태그: `0.1.<실행 번호>`, `sha-<커밋 12자리>`, 브랜치 이름, 기본 브랜치(Dev)에서 실행하면 `latest`.
- Unity `Library` 폴더를 플랫폼별로 캐시해 두 번째 빌드부터 빨라집니다.
- 수동 실행 버튼은 워크플로 파일이 **기본 브랜치(Dev)** 에 있어야 Actions 화면에 나타납니다. 나타난 뒤에는 실행할 브랜치를 고를 수 있습니다.

**CI 이미지를 내 PC Docker에 반영**

1. GHCR 이미지가 비공개이므로 처음 한 번 로그인합니다: `docker login ghcr.io` (사용자 이름: GitHub 계정, 비밀번호: `read:packages` 권한의 Personal Access Token).
2. N3_Server `.env`에 `BATTLE_IMAGE=ghcr.io/lkhwcf-arch/graftwake-battle:latest`(또는 특정 버전 태그)를 넣습니다.
3. N3_Server에서 `npm run docker:battle:pull`: 이미지를 받아 전투 서버를 다시 띄웁니다. Unity가 필요 없습니다.

- `BATTLE_IMAGE`가 없으면 지금처럼 내 PC 빌드(`n3-battle:local`)를 씁니다.
- 메인 서버(N3_Server)만 바뀐 경우에는 Unity 빌드가 필요 없습니다 (`docker compose up -d --build`).

## 8. 미정 사항과 후속 작업

### 8.1 결정이 필요한 것

| 항목 | 현재 설계 | 결정할 내용 |
| --- | --- | --- |
| 전투 서버 배정 | **결정**: 전투 서버 하나, 설정 파일의 고정 주소 | 전투 서버를 여러 대로 늘릴 때(쿠버네티스 등) 메인 서버가 `Room`에 주소를 넣어 줄지 다시 정함 |
| 프로세스당 방 수 | **결정**: 한 프로세스가 여러 방, 현재 10방 이하 운영 | 10방을 넘는 규모가 필요해지면 다시 정함 |
| 입장 확인 | **결정**: 메인 서버가 서명한 1회용 입장권 (Ed25519, [5.1](#51-입장-mirror-authenticator)) | - |
| 끊김·대기 시간 | 임시: 재접속 대기 5초, 3회 ([5.4](#54-끊김-임시-규칙)) | 확정 값, 이탈 시 승패, 처음 전원 접속 대기 시간 (기획) |
| 맵 메시지 형식 | 미정 | `map.proto` 확정 후 |
| Mirror 메시지 포맷 | **결정**: 직접 정의하는 메시지는 Protobuf, Mirror 내장 실시간 동기화는 예외 ([6장](#6-protobuf와-콘텐츠-데이터)) | - |

### 8.2 정리 작업 (확인 후 진행)

2026-12-07 완료:

- Mirror `Examples` 폴더 삭제 (예제 씬과 스크립트. 프로젝트 안에서 참조하는 곳 없음).
- Mirror `Hosting` 폴더(Edgegap 호스팅 플러그인)와 `Transports/Edgegap`(Edgegap 릴레이·로비 Transport) 삭제, Scripting Define `EDGEGAP_PLUGIN_SERVERS` 제거. 우리는 Docker로 직접 띄웁니다.
- `Assets/Plugins/MySql.Data.dll` 삭제. 클라이언트·전투 서버 모두 DB를 직접 쓰지 않습니다 (규칙 5).
- README와 SETUP.md의 폴더 구조를 `GRAFTWAKE` 기준으로 수정.

- `Assets/Plugins`의 `I18N*.dll`(MySql용 문자 인코딩), `LitJson.dll` 삭제. JSON은 `.proto` 메시지 기준으로 `Google.Protobuf`가 처리합니다.

### 8.3 구현 순서 (제안)

1. ~~GRAFTWAKE 어셈블리 구성과 정리 작업 (3장, 8.2)~~ 2026-12-07 완료
2. ~~Protobuf 복사 스크립트와 `Google.Protobuf.dll`, 콘텐츠 변환 (6장)~~ 2026-12-07 완료
3. ~~빌드 스크립트: `-n3Target`, `-n3Network`, 설정 파일 (4장)~~ 2026-12-07 완료
4. ~~전투 서버 시작 코드와 내부 API 연결: setup → 입장 확인 → result (5장)~~ 2026-12-07 구현 (전투 계산·결과 판정은 게임 기획 후)
5. ~~Dockerfile과 compose `battle` 서비스 (7장)~~ 2026-12-07 완료 (로컬). 운영 compose `battle` 서비스 2026-12-08 추가 (VM은 클라우드 확정 후)
6. ~~클라이언트·전투 서버 GitHub CI (7.4)~~ 2026-12-07 작성 (시크릿 등록 후 첫 실행 확인 필요)

## 9. 전투 서버가 처리하는 정보 (책임 범위)

전투 중에 생기는 정보 가운데 전투 동기화 서버가 맡는 것을 정리했습니다 (2026-12-08). 각 항목의 세부 규칙과 데이터 형식은 기획 확정 후 정합니다.

**원칙**

- 결과가 승패, 보상, 다른 플레이어에게 영향을 주는 판정은 **모두 전투 서버**가 합니다 (서버 권한 구조, [README 핵심 규칙](../README.md#서버-구조의-핵심)).
- 클라이언트는 입력을 보내고, 서버가 확정한 결과를 연출합니다. 반응을 빠르게 보이려고 미리 연출(예측)하더라도 최종 값은 서버 기준입니다.
- 규칙 값(웨이브 구성, 맵 변화 조건, 보스 패턴 등)은 코드가 아니라 콘텐츠 데이터([6.2](#62-콘텐츠-json으로-작업-빌드-때-바이너리로-변환-2026-12-07-구현))에 둡니다.
- 전달 방식은 [6장](#6-protobuf와-콘텐츠-데이터) 기준입니다. 위치·회전처럼 계속 바뀌는 값은 Mirror 내장 동기화(`NetworkTransform`, `SyncVar`), 사건(웨이브 시작, 문 열림 등)은 Protobuf 본문의 Mirror 메시지로 보냅니다.

### 9.1 기본 항목 (기획 요청)

| 항목 | 전투 서버가 하는 일 |
| --- | --- |
| 플레이어 입력 | 이동, 공격, 스킬, 상호작용 입력을 받아 검증(쿨타임, 가능 여부, 속도)한 뒤 반영 |
| 플레이어 상태 | 위치, 체력, 행동 상태(공격 중, 피격, 회피 등)를 관리하고 모든 클라이언트에 동기화 |
| 몬스터 스폰 | 웨이브 데이터에 따라 정해진 앵커(스폰 위치)에 정해진 종류와 수만큼 생성 |
| 몬스터 상태 | 위치, 체력, 행동 상태를 관리하고 동기화 |
| 맵 변화 | 조건(예: 웨이브 클리어)이 맞으면 맵 변형 애니메이션 상태를 바꾸고 클라이언트에 알림 |
| 웨이브 진행 상황 | 현재 스테이지·구간·웨이브, 남은 몬스터 수, 다음 웨이브 시작과 구간 클리어 판정. 웨이브는 앞 웨이브 몬스터가 남아 있어도 진행되므로 여러 웨이브의 몬스터가 동시에 있을 수 있음 |

맵·웨이브 데이터 구조는 기획 방향만 나온 상태입니다 (스테이지 > 구간 > 웨이브 배열, 조건 → 동작 규칙, 보스 패턴 별도 파일). 확정되면 `map.proto`와 함께 정합니다.

### 9.2 전투 판정

| 항목 | 전투 서버가 하는 일 |
| --- | --- |
| 피격 판정 | 공격 범위, 투사체, 레이저 판정을 서버에서 확정. 클라이언트는 연출만 함 |
| 대미지 계산 | 공격력, 방어력, 치명타, 무적 시간 적용. 플레이어끼리는 대미지 없음 (팀킬 없음, 2026-12-08 결정) |
| 투사체 | 생성, 이동, 충돌, 소멸 (원거리·레이저 몬스터, 플레이어 원거리 공격) |
| 상태 이상, 버프·디버프 | 적용, 남은 시간, 중첩, 해제 |
| 쿨타임과 자원 | 스킬 쿨타임, 스태미나·마나 등의 최종 값 |
| 사망, 다운, 부활 | 다운 상태, 동료 부활, 부활 횟수 제한 |
| 낙사 | 맵 밖으로 떨어졌을 때 판정과 처리 (사망, 복귀 위치 등은 미정) |

### 9.3 몬스터 AI

| 항목 | 전투 서버가 하는 일 |
| --- | --- |
| 타깃 선정 | 어그로, 가장 가까운 플레이어 등 |
| AI 상태 | 대기, 추적, 공격, 후퇴 전환 |
| 이동 경로 | NavMesh 경로 계산 (방마다 분리된 물리 씬 기준, [3.3](#33-씬과-시작-방식-방마다-씬-하나)) |
| 보스 패턴 | 페이즈 전환(체력 기준 등), 패턴 선택, 예고 표시(바닥 장판 등), 패턴 진행 |

### 9.4 맵 상호작용

| 항목 | 전투 서버가 하는 일 |
| --- | --- |
| 함정 | 바닥 함정·맵 함정의 작동 주기, 발동 조건, 피해 판정 |
| 바닥 버튼 | 누가 어느 버튼을 밟고 있는지, 동시 입력으로 인정하는 시간 범위 |
| 문과 구역 이동 | 열림·닫힘 상태, 플레이어 전원 집결 여부, 다음 맵 이동 처리 |
| 상호작용 오브젝트 | 상자, 레버, 파괴 가능한 오브젝트 |

### 9.5 아이템과 보상

| 항목 | 전투 서버가 하는 일 |
| --- | --- |
| 배치 | 맵에 놓일 아이템의 종류와 위치를 서버가 정해 클라이언트에 알림 (2026-12-08 결정) |
| 드롭 | 드롭 여부와 종류를 서버 난수로 결정 |
| 획득 | 자동 루팅: 플레이어가 획득 범위에 들어오면 서버가 판정해 지급 (동시 진입 시 규칙은 미정) |
| 사용 효과 | 소비 아이템 효과 적용 |
| 전투 내 인벤토리·재화 | 플레이어별로 따로 관리. 획득한 아이템은 그 플레이어만 사용 (2026-12-08 결정) |
| 보상 집계 | 획득 아이템과 경험치를 모아 결과 보고(`BattleResult`)에 담음 |

### 9.6 진행과 흐름

| 항목 | 전투 서버가 하는 일 |
| --- | --- |
| 전투 단계 | 로딩 → 전원 준비 → 시작 → 진행 → 종료 |
| 연출 동기화 | 맵 변형·보스 등장 연출 중 입력 잠금, 연출 시작·종료 시점 맞춤 |
| BGM 변경 시점 | 보스 페이즈 전환 등에서 변경 신호 전달 |
| 타이머 | 제한 시간, 웨이브 사이 대기 시간 |
| 승패 판정 | 보스 처치, 전원 사망, 시간 초과, 이탈 |

### 9.7 세션과 연결

| 항목 | 전투 서버가 하는 일 |
| --- | --- |
| 접속 상태 | 접속, 끊김, 재접속 (임시 규칙 [5.4](#54-끊김-임시-규칙)) |
| 재접속 복구 | 다시 들어온 플레이어에게 현재 상태 전체(맵 단계, 웨이브, 몬스터, 본인 상태)를 보냄 |
| 이탈 처리 | 이탈한 플레이어 캐릭터 처리, 난이도 조정 여부 |
| 지연 측정 | 핑 측정과 지연 보정 |

### 9.8 통계와 결과 (메인 서버 보고용)

| 항목 | 전투 서버가 하는 일 |
| --- | --- |
| 플레이어별 기록 | 처치 수, 가한·받은 대미지, 사망·부활 횟수 |
| 클리어 정보 | 클리어 시간, 도달한 스테이지와 웨이브 |
| 이상 감지 기록 | 이동 속도 초과, 불가능한 입력 빈도 등 치트 탐지용 기록 |

보고 항목이 늘어나면 `internal.proto`의 `BattleResult`에 필드를 추가합니다.

### 9.9 클라이언트 연출 이벤트

서버는 발생 시점과 결과만 알리고, 연출은 클라이언트가 합니다.

| 항목 | 전투 서버가 알리는 것 |
| --- | --- |
| 피격·처치 | 피격 대상, 대미지 숫자, 처치 여부 |
| 알림 | "웨이브 2 시작", "문이 열렸습니다" 같은 UI 알림 |
| 카메라 연출 | 화면 흔들림, 보스 클로즈업 신호 |

### 9.10 기획 결정 사항

2026-12-08 결정:

| 항목 | 결정 |
| --- | --- |
| 진행 방식 | **협동 게임**. 파티원이 함께 같은 구역에서 같은 웨이브를 진행 |
| 아군 피해 | **없음** (팀킬 없음) |
| 아이템 사용 | **개별 사용**. 플레이어별 인벤토리 |
| 아이템 위치 | **서버가 정해서 제공** ([9.5](#95-아이템과-보상)) |
| 도중 합류 | **없음**. 시작할 때의 참가자만 플레이 (끊긴 참가자의 재접속은 [5.4](#54-끊김-임시-규칙)대로 받음) |
| 한 판의 범위 | **한 전투 = 1~4스테이지 전체**. 문을 지나 다음 스테이지로 이어지고, 결과 보고는 전투가 끝날 때 한 번 |
| 웨이브 진행 | **앞 웨이브 몬스터가 남아 있어도 다음 웨이브가 진행**됨. 플레이어에게 웨이브 경계가 뚜렷하게 보이지 않음 |
| 아이템 획득 | **자동 루팅**. 가까이 가면 자동으로 획득 |

아직 정할 것:

| 항목 | 정할 내용 |
| --- | --- |
| 낙사 | 맵 밖으로 떨어졌을 때 사망인지, 체력 감소 후 복귀인지, 복귀 위치 |
| 다음 웨이브 조건 | 앞 웨이브와 상관없이 무엇으로 다음 웨이브를 시작하는지 (시간 경과, 남은 몬스터 수 등). 맵 변형(X-1-3)과 문 열림(X-2-3)은 "모든 몬스터 처치" 조건 방향 |
| 부활 | 고려 중: 부활 가능 여부와 횟수 |
| 자동 루팅 대상 | 여러 명이 동시에 범위 안에 있을 때 누가 갖는지, 아이템이 플레이어마다 따로 생기는지 |
