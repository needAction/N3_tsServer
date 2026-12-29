# 스테이지(씬)별 맵 전달

> 작성일: 2026-12-29 · 대상: 전투 서버 담당자, 메인 서버 작업자, 기획 데이터 작업자
> 선행 문서: [BATTLE_SETUP_PUSH.md](BATTLE_SETUP_PUSH.md) (방 시작 때 전투 정보 전달)

## 1. 작업 이유

- 맵 파일이 `stage_<스테이지>_<방>.json`으로 나뉘었습니다. 스테이지 번호가 바뀌면 씬이 바뀝니다.
- 예전에는 시드로 맵 **하나**를 골라 보냈고, 1-2는 전투 서버가 자기 빌드 안의 파일을 읽었습니다.
- 전투 서버는 메인 서버가 보낸 맵·몬스터·플레이어 정보로만 구동되어야 합니다.

## 2. 작업 방식

```mermaid
sequenceDiagram
    participant M as 메인 서버
    participant B as 전투 서버
    Note over M: 방 시작: 모든 스테이지 맵 확정·저장
    M->>B: POST /battles/setup<br/>BattleSetup{stage: stage_01 (01_01, 01_02), next = stage_02, player_info, monster_info}
    B-->>M: BattleSetupAck{map_sha256, stage_map_sha256[]}
    Note over B: 1-1 → 1-2 (같은 씬)
    Note over B: 씬 전환
    B->>M: POST /internal/battles/stage {room_id, stage_id: stage_02}
    M-->>B: StageMaps{02_01 ~ 02_마지막, next}
    Note over B: 전투가 붙는 스테이지까지 반복 (마지막은 stage_boss)
```

| 결정 | 이유 |
| --- | --- |
| 다음 스테이지는 전투 서버가 요청 | 씬이 바뀌는 때는 전투 서버만 압니다. 응답을 못 받으면 같은 요청을 다시 보내면 됩니다 |
| 응답에 `next_stage_id` | 전투 서버가 스테이지 수나 보스 순서를 몰라도 됩니다. 비어 있으면 마지막입니다 |
| 방 시작 때 모든 맵을 확정해 `started_rooms`에 저장 | 메인 서버를 재시작하거나 기획 값을 바꿔도, 진행 중인 방은 끝까지 같은 맵을 씁니다 |
| 맵마다 sha256, ack 에도 맵마다 해시 | 스테이지 묶음도 첫 맵처럼 손상을 확인합니다 |
| `map_data`에 첫 맵을 계속 넣음 | 예전 전투 서버도 1-1로 시작할 수 있습니다. 클라이언트에 보내는 맵도 그대로입니다 |
| 간단 형식은 `MapDefinition.map`으로 읽음 | 기획 JSON을 고치지 않고 읽습니다. 보낼 때 최상위 `map_id`를 채웁니다 |

### 씬 전환 순서 (1-2 → 2스테이지)

```mermaid
sequenceDiagram
    participant C as 클라이언트 2명
    participant B as 전투 서버
    participant M as 메인 서버
    Note over C,B: 1-2 클리어 → 둘 다 다리 끝 승강기에 탐
    B-->>C: BattleSnapshot{room 2, COMPLETE}
    Note over C: 승강기 연출 (5.4초)
    B->>M: POST /internal/battles/stage {stage_02}
    M-->>B: StageMaps{02_01 ~ 02_마지막}
    Note over B: Stage2_Perfusion_Hall 불러오기
    B->>C: BattleStart{02_01 맵, first_room 3} (연출이 끝난 뒤)
    Note over C: 같은 씬 불러오기
    C->>B: BattleReady{ok}
    Note over B: 모두 준비 + 서버 씬 열림 → 상태를 이어 새 씬에 세움
    B-->>C: BattleSnapshot{room 3}
    Note over C,B: 2-1 웨이브 (room 3) → 문 열림 → 2-2 (room 4) → 2-3 (room 5)
    Note over B: 마지막 방을 다 깨면 성공, 결과 저장
```

- 체력·탄·광폭화·궁극기·처치 수는 이어집니다. 남은 몬스터와 탄은 지웁니다.
- `first_room`: 비신뢰 채널로 늦게 온 이전 씬 스냅샷을 클라이언트가 버리는 기준입니다.
- 승강기 조건은 LAN과 같습니다. 남은 참가자가 모두 서 있는 채로 타야 출발합니다 (예전 전용 서버: 한 명만 다리에 올라서도 끝).

### 스테이지 2 웨이브 진행

| room | 맵 | 공간 | 시작 | 다 깨면 |
| --- | --- | --- | --- | --- |
| 3 | 2-1 | Stage2 씬 2-1 | 생존자 한 명이 방에 들어옴 | 북쪽 문이 열림 |
| 4 | 2-2 | Stage2 씬 2-2 (다리 건너) | 생존자 한 명이 방에 들어옴 | 바로 2-3으로 |
| 5 | 2-3 | **2-2 자리에서 이어 함** (씬에 2-3 공간이 없음) | 바로 | 전투 성공 |

- 방 수는 메인 서버가 보낸 맵 수를 따릅니다. `stage_02_04`를 추가하면 room 6으로 이어집니다.
- 스폰 위치: 그 방 바닥 안에 있는 씬의 `MonsterSpawn_*`, 없으면 임시 위치(`StageTwoLayout.DefaultAnchor`). 씬에 놓으면 코드 수정 없이 그 자리를 씁니다.
- `charger`·`grabber`는 판정이 없어 **스폰하지 않고** 서버 로그에 뺀 수를 남깁니다. 웨이브 몬스터 수가 그만큼 적습니다.
- 스폰 간격·동시 수·시작 대기는 맵에 없어 1-1의 같은 번호 웨이브 값을 씁니다 (1-2와 같음).

### 전투 서버가 쓰는 메인 서버 API

| API | 쓰는 때 |
| --- | --- |
| `POST /internal/battles/setup` | 밀어 넣기를 받지 못한 방의 전투 정보 (첫 스테이지 맵 포함) |
| `POST /internal/battles/stage` | 씬 전환 때 다음 스테이지의 맵 전부 (`stage_02` … `stage_boss`) |
| `POST /internal/battles/presence` | 준비·진행 상태 보고 |
| `POST /internal/battles/result` | 결과 저장 |
| `POST /internal/battles/abort` | 결과 없이 끝난 전투 |

## 3. 작업 결과

| 데이터 | 전투 서버가 쓰는 원본 |
| --- | --- |
| 1-1 맵 | `BattleSetup.map_data` (기존 그대로) |
| 1-2 맵 | `BattleSetup.stage` (**변경**: 빌드 안 파일을 읽지 않음) |
| 플레이어·몬스터 | `player_info`, `monster_info` (기존 그대로) |
| 스테이지 2 이후 | 씬 전환 때 `MainServerApi.FetchStageAsync`로 받은 맵으로 2-1 → 2-2 → 2-3 웨이브를 진행 |

- 메인 서버: `src/content/stages.ts`, `src/content/mapCheck.ts`, `src/matchmaking/map.ts`, `src/http/routes/internal.ts`
- 전투 서버(GRAFTWAKE `Assets/3.Script/Server/`): `BattleSetupCheck.cs`, `BattleRoom.cs`, `MainServerApi.cs`, `BattleServer.cs`(`UpdateStageChange`), `ServerBattle.cs`(`EnterStageTwo`), `SetupReceiver.cs`
- 클라이언트: `SceneFlow.cs`, `BattleClient.cs`, `LanWorld.cs`. 공용: `Shared/Maps/BattleScene.cs`(맵 → 씬), `StageTwoLayout.cs`(도착 자리·충돌)
- 확인: Unity EditMode 전체 테스트와 메인 서버 테스트 통과. 실제 서버와 클라이언트 두 개로 1-1부터 2-3까지 자동 플레이도 통과 ([테스트 결과](BATTLE_STAGE2_PLAYTEST.md))
- `Resources/Balance`의 파일은 LAN·1인·에디터 테스트용으로만 남아 있습니다.

## 4. 실제 환경 기대 결과

- 메인 서버 로그: `battle setup pushed`에 `stageMaps: stage_01_01,stage_01_02`
- 전투 서버 로그: `방 생성(밀어 넣기): … 스테이지 stage_01 [stage_01_01, stage_01_02]`
- `stage_01_02.json`을 고치고 메인 서버만 다시 시작하면, 다음 방부터 1-2에 반영됩니다. 전투 서버 빌드는 필요 없습니다.
- 씬 전환 때 전투 서버 로그: `씬 전환 시작` → `다음 스테이지 맵 받음` → `씬 전환 완료`
- **전투 서버와 클라이언트는 같이 배포합니다.** 예전 클라이언트는 두 번째 BattleStart를 무시해, 30초 뒤 전적 없이 방이 닫힙니다.
- **배포 순서: 메인 서버 먼저, 전투 서버 다음.** 새 전투 서버는 `stage`가 없는 전투 정보를 400으로 거절합니다.

## 5. 예상되는 문제와 남은 일

| 항목 | 내용 |
| --- | --- |
| 새 몬스터 | `charger`·`grabber`의 서버 판정과 클라이언트 표시가 필요합니다. 준비되면 `StageMapJson.PendingTypes`에서 `MonsterTypes`로 옮깁니다 |
| 스폰 위치 | 임시 위치입니다. Stage2 씬의 방마다 `MonsterSpawn_*`를 놓아야 합니다 |
| 2-3 공간 | 씬에 없습니다. 생기면 `StageTwoLayout.RoomArena`와 충돌(`Ground`)에 추가합니다 |
| LAN·1인 테스트 | 스테이지 2 웨이브는 전용 서버에만 붙였습니다 |
| 씬 전환 실패 | 맵을 못 받거나, 서버·클라이언트가 씬을 못 열거나, 30초 안에 준비가 안 되면 "맵 로드 실패"로 방을 닫습니다. **1-2까지 깬 전적도 남지 않습니다** (전투 시작 실패와 같은 처리) |
| 전환 중 접속 끊김 | 끊긴 사람은 이탈 처리되고 남은 사람은 계속합니다. 모두 끊기면 결과 없이 닫힙니다 |
| 스테이지 3 이후 | `BattleScene`에 스테이지 2 씬만 연결했습니다. 스테이지 3을 붙일 때 씬과 도착 자리를 추가해야 합니다 |
| 스테이지 1에 방을 3개 이상 넣을 때 | 전투 서버는 한 씬에 방 2개까지만 진행합니다. 3개면 건너뛰지 않고 400으로 거절해 방이 시작되지 않습니다 |
| `stage_boss.json` | 아직 없습니다. 파일을 추가하면 마지막 스테이지로 자동으로 이어집니다 |
| 간단 형식에 없는 값 | 스폰 간격과 동시 수가 없어, 1-2는 1-1의 같은 번호 웨이브 값을 씁니다 (기존 그대로) |
