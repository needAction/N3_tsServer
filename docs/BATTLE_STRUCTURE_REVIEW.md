# 전투 구조 검토: 지적 사항 확인 결과

> 2026-12-14, 코드 대조 검토. 전투 구조 분석 요청서의 지적 사항을 실제 코드·맵 데이터와 비교한 결과입니다.
> 구현은 하지 않았습니다. 이 문서는 "무엇이 맞고, 무엇이 틀렸고, 무엇부터 해야 하는지"만 정리합니다.
> **2026-12-14 갱신**: 검토 뒤 반영된 작업을 [0. 진행 상황](#0-진행-상황-2026-12-14-갱신)에 정리하고, 2·3·5·6·7장에 반영 여부를 표시했습니다. 4장의 줄 번호는 검토 당시 기준입니다.

대상 코드: `GRAFTWAKE/Assets/3.Script/` 아래 `Client/Battle/BattleWorld.cs`, `Client/Battle/BattleClient.cs`, `Client/Flow/SceneFlow.cs`, `Server/BattleServer.cs`, `Server/BattleRoom.cs`, `Server/BattleSetupCheck.cs`, `Server/ServerBattleAuthenticator.cs`
대상 데이터: `N3_Server/proto/n3/v1/map.proto`, `battle.proto`, `content/n3.v1.MapDefinition/GRAFTWAKE_1-1_Runtime_DESIGN_PROPOSAL_v08.json`

---

## 0. 진행 상황 (2026-12-14 갱신)

| 항목 | 상태 | 내용 | 커밋 |
| --- | --- | --- | --- |
| 씬 로드 순서 변경 (3.5) | ✅ 완료 | 접속 → BattleStart(맵 확인) → `guideReview.mapMetadata.sceneFile` 씬 → BattleWorld. 값이 비어 있으면 Stage1 기본 씬 | GRAFTWAKE `18361f7` |
| 맵 확인 실패 시 서버에 알림 (3.6) | ✅ 완료 | 클라이언트가 `BattleReady{ok, reason}`로 성공·실패를 알림. 씬 준비는 5초 동안 다시 시도, 맵 데이터 오류는 바로 실패. 두 명 모두 ok여야 전투 시작, 실패·30초 무응답이면 방 전체 종료 | GRAFTWAKE `9518edd`(NYM, 해시 실패 시 종료) · `4a3b09e`, N3_Server `ba82add` |
| 고정 Tick (3.4, 5-B) | ✅ 완료 | 초당 30스텝 고정 계산. 스냅샷 `tick` = 마지막 스텝 번호 (전송 횟수 아님) | GRAFTWAKE `9518edd` (NYM) |
| 입력 순번 (5-A) | ✅ 완료 | `PlayerInput.seq` (optional). 늦게 온 입력·중복은 버림 | N3_Server `e1b0839`, GRAFTWAKE `9518edd` (NYM) |
| 빌드 씬 목록 (5-C) | ✅ 완료 | Stage4 두 씬 추가 | GRAFTWAKE `f7c8139` |
| 콘텐츠 반영 시점 맵 검사 (5-E) | 🟡 일부 | 메인 서버 콘텐츠 로드 때 검사 (`src/content/mapCheck.ts`). 전투 시작 시점(C#)은 아직 해시·파싱·map_id만 | N3_Server `f125c69` · `99f84ef` |
| 결과 없이 끝난 전투 처리 (3.7 일부) | ✅ 완료 | 맵 로드 실패·전원 이탈은 전적 없이(협동 게임) 메인 서버에 무산 보고(`POST /internal/battles/abort`), 메인 서버는 방을 바로 지움 | GRAFTWAKE `345c717` · `fa41653`, N3_Server `0b8d784` |
| 결과 보고 재시도 | ✅ 완료 | 1초 제한 × 3회, 응답을 받거나 실패하면 방 해제 | GRAFTWAKE `a26c740` |

**남은 것**: 기획 값 채우기(①), 위치·영역 타입(②), 전투 시작 시점 맵 검사(③), 서버 맵 인스턴스·충돌(④·⑤), 웨이브·기믹·승패(⑥), 방별 NavMesh(5-D). 6장 그림 참고.

---

## 1. 한눈에 보기

```mermaid
pie showData
    title 문제 지적 판정 (서버 8 + 클라이언트 8 = 16건)
    "맞음" : 11
    "맞지만 해결책이 부족 (클라 1·5·6)" : 3
    "과장·과소 평가 (서버 3·5)" : 2
```

이와 별도로 **수정 계획(1~5단계) 중 2건은 전제가 틀렸습니다** (3.1, 3.2). 4단계는 몬스터·웨이브·기믹 구현과 무승부·제한 시간 결정 전에는 시작할 수 없습니다 (3.7).

| 판정 | 뜻 |
| --- | --- |
| 맞음 | 코드에서 그대로 확인됨 |
| 맞지만 해결책이 부족 | 문제는 맞는데 제안한 방법만으로는 안 됨 |
| 과장·과소 평가 | 사실관계 일부가 다름 |
| 전제가 틀림 | 제안이 기대는 데이터·계약이 아직 없음 |

**가장 중요한 결론**: 맵 파일(1-1 v08)과 그 형식은 정해져 있지만, **배치 값(씬·시작 위치·이동/충돌 영역)은 비어 있습니다(`null`)**. 요청서의 1단계(맵 계약·검증)는 이 값이 있다고 가정하므로, 그대로 필수 검증을 넣으면 모든 전투가 시작되지 않습니다.

- **값만 채우면 되는 항목**: 씬 파일, 시작 앵커 ID, 좌표 단위, 압박 스폰 앵커 ID (타입이 이미 정해져 있음)
- **타입을 먼저 정해야 하는 항목**: 시작 좌표, 이동 가능 영역, 충돌 영역, 웨이브 스폰 좌표 (지금은 `google.protobuf.Value`라 어떤 모양이든 들어감)

---

## 2. 현재 구조 (있는 것과 없는 것)

```mermaid
flowchart LR
    subgraph Main["메인 서버"]
        Content["맵 콘텐츠 JSON<br/>(1-1 하나)"]
        Room["방 시작"]
    end
    subgraph Battle["전투 서버"]
        Check["BattleSetupCheck<br/>방·명단·시드·해시·크기"]
        BRoom["BattleRoom<br/>빈 물리 씬 · Loading → InBattle"]
        Sim["Advance<br/>고정 30스텝, Vector3 누적"]
        Finish["FinishAsync<br/>(승패 판정)"]:::missing
        Abort["무산 보고<br/>맵 로드 실패 · 전원 이탈"]:::done
    end
    subgraph Client["클라이언트"]
        Flow["SceneFlow<br/>접속 → BattleStart → sceneFile 씬"]:::done
        BC["BattleClient<br/>해시 확인 → BattleReady"]:::done
        BW["BattleWorld<br/>큐브 표시·입력 전송"]
    end

    Content --> Room -->|BattleSetup 밀어 넣기| Check --> BRoom --> Sim
    Sim -->|Snapshot 20Hz, tick = 스텝 번호| BC --> BW
    BW -->|PlayerInput move_x, move_z, seq| Sim
    BC -->|BattleReady ok/실패| BRoom
    Flow --> BC
    Sim -. 호출 경로 없음 .-> Finish
    Finish -. 결과 보고 .-> Main
    BRoom --> Abort -->|/internal/battles/abort| Main

    MapInst["맵 인스턴스·충돌·NavMesh"]:::missing -.-> BRoom

    classDef missing fill:#fde2e2,stroke:#c0392b,stroke-dasharray: 4 3,color:#7b241c
    classDef done fill:#e3f4e1,stroke:#2e7d32
```

빨간 점선 = 아직 없는 것, 초록 = 검토 뒤 반영된 것 (2026-12-14).

---

## 3. 잘못 지적된 부분과 이유

### 3.1 [전제가 틀림] 1단계 "SceneFile·시작 위치·이동/충돌 영역·앵커 검증"

맵 파일과 형식은 정해져 있지만 배치 값은 비어 있습니다. 파일 스스로도 `status: design_only_not_validated_against_proto`, `deliveryPurpose: planning_source_for_developer_mapping_not_commit_ready_content`로 표시하고, 커밋 전 할 일에 "실제 씬·플레이어·몬스터·드롭·앵커·오디오 참조 확정"을 남겨 두었습니다.

| 항목 | 위치 | 타입 | 1-1 맵 값 | 필요한 것 |
| --- | --- | --- | --- | --- |
| 씬 파일 | `guideReview.mapMetadata.sceneFile` | `ReviewedString` | `null` (undecided) | 값만 채우면 됨 |
| 시작 앵커 A·B | `guideReview.mapMetadata.playerStartLocations[].anchorId` | `string` | `null` (anchor_selection_pending) | 값만 채우면 됨 |
| 좌표 단위 | `guideReview.mapMetadata.worldUnitToMeters` | `float` | `null` | 값만 채우면 됨 |
| 압박 스폰 앵커 | `objectivePressure.spawnAnchorIds` | `string[]` | `PressureSpawn_01~04` (임시 이름) | 실제 앵커 ID로 교체 |
| 시작 좌표 A·B | `guideReview.mapMetadata.playerStartLocations[].position` | `google.protobuf.Value` | `null` | **타입 먼저** (예: `Vec3`) |
| 이동 가능 영역 | `guideReview.mapMetadata.walkableArea` | `ReviewedValue` (구조 미정) | `null` (undecided_level_layout) | **타입 먼저** (예: 다각형 목록 또는 충돌 프리팹 참조) |
| 충돌 영역 | `guideReview.mapMetadata.blockedAndCollisionAreas` | `ReviewedValue` (구조 미정) | `null` (undecided_level_layout) | **타입 먼저** |
| 웨이브 스폰 좌표 | `spawnPolicy.anchorSelection.worldPositions` | `google.protobuf.Value` | `null` | **타입 먼저** |
| 맵 ID ↔ 씬 경계 | `campaignRoute.actualMapIdsAndSceneFileBoundaries` | `google.protobuf.Value` | `null` | 여러 맵이 생길 때 |

**이유**: 검증할 값이 아직 비어 있습니다. 지금 필수 검증을 넣으면 유일한 맵이 실패해 전투가 하나도 시작되지 않습니다. 또 `google.protobuf.Value` 항목은 `[1,0,2]`, `{x,y,z}`, 다각형 목록 등 어떤 모양이든 통과하므로, 값이 들어와도 타입을 정하기 전에는 서버·클라이언트가 같은 방식으로 읽을 수 없습니다.

### 3.2 [전제가 틀림] "MapDefinition의 필드로 검증"

```mermaid
flowchart TB
    MD["MapDefinition (런타임 계약)"]
    MD --> SP["spawn_policy · clear_policy · music · start_policy ..."]
    MD --> GR["guide_review (검토용 메타데이터)"]
    GR --> MM["map_metadata"]
    MM --> X1["scene_file: ReviewedString"]
    MM --> X2["player_start_locations[].position: google.protobuf.Value"]
    MM --> X3["walkable_area: ReviewedValue (구조 미정)"]
    MM --> X4["blocked_and_collision_areas: ReviewedValue (구조 미정)"]
    style GR fill:#fff4d6,stroke:#b7950b
    style MM fill:#fff4d6,stroke:#b7950b
```

**이유**: 요청서가 검증하려는 필드들은 `GuideReview`(기획 검토 기록) 안에 있고, 위치·영역은 타입이 "구조 미정"(`google.protobuf.Value`)입니다. 검증 전에 두 가지를 정해야 합니다. 요청서에는 이 단계가 없습니다.

1. **위치·영역 타입 정하기** (필수): 시작 좌표·웨이브 스폰 좌표는 `Vec3`, 영역은 다각형 목록 또는 충돌 프리팹 참조 등.
2. **필드 위치 정하기** (선택):
   - `guideReview.mapMetadata`에서 그대로 읽기: 기획 JSON이 바뀌지 않음.
   - `MapDefinition` 최상위로 옮기기: 런타임 데이터와 검토 기록이 분리됨. 기획 JSON의 키 위치가 바뀌므로 기획팀에 알려야 함.

### 3.3 [과소 평가] 서버 5번 "BattleSetupCheck는 MapId, 해시, 크기 정도만 검사"

실제 검사 항목: 방 ID, 가져오기 요청 방과 일치, **2인 명단(빈 값·중복 없음)**, **시드 0 아님**, 크기 상한, sha256 길이·일치, MapDefinition 파싱, map_id 존재.
"맵 내용(씬·위치·영역)은 검사하지 않는다"는 지적 자체는 맞습니다.

### 3.4 [과장] 서버 3번 "고정 Tick으로 결정론적 시뮬레이션"

`Time.deltaTime` 기반 이동은 맞습니다(`BattleServer.cs:247`). 하지만 고정 Tick이 결정론을 보장하지는 않습니다. Unity 물리·float 연산은 플랫폼 간 결과가 같다는 보장이 없습니다.
서버 권한 구조에서는 결정론이 필수가 아니고, 리플레이는 **입력 기록 + 스냅샷 기록** 방식이 현실적입니다. 고정 Tick 자체는 필요합니다(속도·판정 안정, 입력 순서 기준).

### 3.5 [해결책 부족] 클라이언트 5·6번 "MapId로 씬 Resolver"

```mermaid
sequenceDiagram
    participant L as 로비
    participant F as SceneFlow
    participant B as 전투 서버
    Note over F: 지금 순서
    L->>F: EnterBattle(roomId)
    F->>F: Stage1 씬 로드 (MapId 모름)
    F->>B: 접속·입장
    B-->>F: BattleStart (여기서 처음 MapId를 앎)
```

**이유**: 씬을 고르는 시점에는 MapId를 모릅니다. 메인 서버 Room 응답에는 맵이 일부러 빠져 있습니다(테스트로 확인). Resolver만 만들어서는 안 되고, **접속 → BattleStart → 씬 로드**로 순서를 바꾸는 작업이 함께 필요합니다.

> **반영됨 (GRAFTWAKE `18361f7`)**: 순서를 바꿨고, 씬은 `guideReview.mapMetadata.sceneFile` 값으로 고릅니다 (비어 있으면 Stage1 기본 씬). 서버 충돌 프리팹·표현 프리팹까지 고르는 Resolver(④)는 아직입니다.

### 3.6 [해결책 부족] 클라이언트 1번 "해시 실패해도 전투 활성화"

맞습니다(`BattleClient.cs:191-193`, `_latestMap`이 null이어도 `_battleActive = true`).
하지만 클라이언트만 활성화를 거부하면 서버는 계속 InBattle이고 그 플레이어는 가만히 서 있게 됩니다. **서버에 알리는 경로**(연결 종료 또는 새 실패 메시지)가 필요합니다.

> **반영됨 (GRAFTWAKE `4a3b09e`, N3_Server `ba82add`)**: 새 메시지 `BattleReady{ok, reason}`. 서버는 전원 접속 후 `Loading` 상태로 두 명의 준비를 기다리고, 실패·30초 무응답이면 사유를 담은 `BattleEnd`를 보내고 방을 닫습니다. 메인 서버에는 무산을 보고합니다 (`0b8d784`).

### 3.7 [해결책 부족] 4단계 "승패 조건 구현, FinishAsync 연결"

호출 경로가 없다는 지적은 맞습니다. 하지만 승리 조건이 `map_gimmick_solved_after_normal_waves_then_passage_available`로 몬스터·웨이브·기믹이 있어야 판정할 수 있고, 무승부 조건·제한 시간도 미정입니다(`drawCondition`, `timeLimitSeconds` 값 없음). 이 둘이 정해지고 몬스터·웨이브·기믹이 구현되기 전에는 시작할 수 없습니다.

> **결정 (2026-12-14)**: 협동 게임이라 무승부·패배 전적은 쌓지 않습니다. 결과 없이 끝난 전투(맵 로드 실패, 전원 이탈)는 결과 보고 대신 무산 보고로 메인 서버의 방만 지웁니다. 승리 판정과 실패 조건(제한 시간 등)은 여전히 기획 확정 후입니다.

---

## 4. 맞게 지적된 부분

| 구분 | 지적 | 근거 |
| --- | --- | --- |
| 서버 1 | 빈 물리 씬만 만들고 맵 인스턴스 없음 | `BattleServer.cs:297` `CreateScene` |
| 서버 2 | 충돌·경계·낙사 판정 없음 | `BattleRoom.cs:66-73` |
| 서버 4 | 맵은 로그·확인·BattleStart 재전송에만 쓰임 | `BattleRoom.Map` 사용처 |
| 서버 6·7 | FinishAsync 호출 경로 없음 → BattleEnd·결과 보고 없음 | 호출처 0곳. 전원 이탈 시에도 보고 없이 방 닫음 |
| 서버 8 | 시작 위치가 X축 2m 간격 임시값 | `BattleRoom.cs:58-60` |
| 클라 2 | 맵을 만들지 않고 로그만 남김 | `BattleWorld.cs:136-145` |
| 클라 3 | TestCubeWasdMover 위치를 기준점으로 씀 | `BattleWorld.cs:43-48` |
| 클라 4·7 | 시작 위치 미사용, 임시 큐브만 표시 | `BattleWorld.cs:189-200` |
| 클라 5 | 전투 씬 하드코딩 (단, 한 곳에서만 관리) | `SceneFlow.cs:19` |
| 클라 8 | 서버에 충돌이 없어 맵 밖 이동 가능 | 서버 2와 같은 원인 |

---

## 5. 요청서에서 빠진 문제

| # | 문제 | 근거 | 영향 |
| --- | --- | --- | --- |
| A | `PlayerInput`에 순번·tick 없음 | `battle.proto` (`move_x`, `move_z`만) | 입력을 "명령"으로 다루기·리플레이 불가. **✅ 반영됨**: `optional uint32 seq` (N3_Server `e1b0839`, GRAFTWAKE `9518edd`) |
| B | 스냅샷 `Tick`이 시뮬레이션 단계가 아니라 전송 횟수 | `BattleRoom.CreateSnapshot` `++Tick` | 고정 Tick 도입 시 정의를 바꿔야 함. **✅ 반영됨**: 초당 30스텝 고정 계산, `tick` = 마지막 스텝 번호 (GRAFTWAKE `9518edd`) |
| C | Stage4 씬이 클라이언트 빌드 목록에 없음 | `Content/n3.v1.BuildScenes/client.json` | Resolver가 있어도 빌드에서 Stage4 로드 실패. **✅ 반영됨** (GRAFTWAKE `f7c8139`) |
| D | NavMesh는 방(물리 씬)별로 분리되지 않음 | `LocalPhysicsMode`는 물리만 분리 | 같은 맵 방 여러 개가 같은 좌표면 NavMesh가 겹침 |
| E | 맵 검증 시점이 늦음 | 전투 시작 때만 확인 | 콘텐츠 반영·CI 단계 검증이 필요. **2026-12-14 일부 반영**: 메인 서버 콘텐츠 로드 때 맵 내용 검사(`src/content/mapCheck.ts`, `content/README.md`). 지금 확인할 수 있는 값은 오류, 비어 있는 배치 값은 경고 |

---

## 6. 조정한 작업 순서

```mermaid
flowchart TB
    subgraph NOW["지금 바로 가능 (기획 결정 불필요) - 모두 완료"]
        direction LR
        N1["클라: 맵 확인 실패 시<br/>전투 비활성 + 서버에 알림<br/>✅ BattleReady"]:::done
        N2["서버: 고정 Tick<br/>(스냅샷 Tick 재정의)<br/>✅ 30스텝"]:::done
        N3["씬 로드 순서 변경<br/>접속 → BattleStart → 로드<br/>✅"]:::done
        N4["빌드 씬 목록 정리<br/>(Stage4 누락)<br/>✅"]:::done
    end

    P1["① 기획 값 채우기<br/>씬 · 시작 앵커 ID · 좌표 단위 · 스폰 앵커 ID<br/>(형식은 이미 있음)"]:::plan
    P2["② proto 변경<br/>위치·영역 타입 정하기 (Vec3, 영역 형식)<br/>필드 위치 결정 · PlayerInput 순번 추가"]
    P3["③ 공유 MapValidator<br/>콘텐츠 반영 시점 ✅ + 전투 시작 시점"]:::partial
    P4["④ MapAssetResolver<br/>MapId → 씬·서버 충돌 프리팹·표현 프리팹"]
    P5["⑤ 시작 앵커 배치 · 충돌/이동 영역 판정"]
    P6["⑥ 웨이브 · 기믹 · 승패 → FinishAsync 연결"]:::plan

    P1 --> P2 --> P3 --> P4 --> P5 --> P6
    N3 --> P4
    N2 --> P5

    classDef plan fill:#e8f0fe,stroke:#2c5aa0
    classDef done fill:#e3f4e1,stroke:#2e7d32
    classDef partial fill:#fff4d6,stroke:#b7950b
```

파란 상자 = 기획 값이나 결정이 있어야 시작 가능, 초록 = 완료, 노랑 = 일부 완료 (2026-12-14).

---

## 7. 목표 데이터 흐름 (요청서 원칙 기준)

```mermaid
sequenceDiagram
    participant M as 메인 서버
    participant S as 전투 서버
    participant C as 클라이언트
    M->>S: BattleSetup (맵 바이트·해시·시드·명단)
    S->>S: MapValidator 확인 → MapAssetResolver로 서버 맵 인스턴스 생성
    C->>S: 접속 (입장권 확인, 기존 그대로)
    S-->>C: BattleStart (맵 바이트·해시)
    C->>C: 해시 + MapValidator 확인
    C->>C: MapId로 씬/프리팹 로드 (실패 시 5초 동안 다시 시도)
    C-->>S: BattleReady{ok, reason}
    alt 누군가 실패 또는 30초 무응답
        S-->>C: BattleEnd{reason}
        S->>M: 무산 보고 /internal/battles/abort (전적 없음)
    else 두 명 모두 준비
        loop 고정 Tick
            C->>S: PlayerInput (순번 포함)
            S->>S: 입력 적용 → 충돌·영역 판정 → 상태 갱신
            S-->>C: Snapshot (tick) / Event
        end
        S-->>C: BattleEnd
        S->>M: 결과 보고 (1초 × 3회, 이후 방 해제)
    end
```

---

## 8. 위험 요소

| 위험 | 내용 |
| --- | --- |
| 배치 값·타입 미정 | 위치·영역 타입을 정하기 전에 구현하면 형식이 바뀔 때마다 proto·검증·데이터를 다시 고쳐야 함 |
| proto 호환 | 위치·영역 타입을 바꾸거나 필드를 옮길 때 메인 서버·전투 서버·클라이언트를 같이 배포해야 함 (해시 확인은 바이트 단위라 영향 없음) |
| 씬 로드 순서 변경 | 재접속·씬 종료·로드 실패 시 이벤트 구독·연결 정리 경로가 늘어남 |
| 방별 맵 인스턴스 | 방마다 충돌 프리팹을 만들면 메모리·로드 시간 증가, NavMesh 분리 방법 필요 |
| 결정론 기대 | 고정 Tick만으로 리플레이 재현이 된다고 가정하면 안 됨 |
