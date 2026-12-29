# 전투 정보에 플레이어·몬스터 정의 추가

> 작성일: 2026-12-21 · 대상: 전투 서버 담당자, 메인 서버 작업자, 기획 데이터 작업자
> 선행 문서: [BATTLE_SETUP_PUSH.md](BATTLE_SETUP_PUSH.md) (맵·시드 전달 방식)

## 1. 한눈에 보기

방이 시작될 때 메인 서버가 전투 서버로 보내는 `BattleSetup`에 **필드 두 개를 추가**했습니다. API 주소, 맵 전달, 해시 확인, 응답(ack), 재시도는 그대로입니다.

| 정보 | `BattleSetup` 필드 | 형식 | 상태 |
| --- | --- | --- | --- |
| 맵 | `map_data`(7), `map_sha256`(8) | `MapDefinition` 바이트 + 해시 | 기존 그대로 |
| 플레이어 | `player_info`(10) | `PlayerDef` 메시지 | **추가** |
| 몬스터 | `monster_info`(11) | `MonsterDef` 메시지 | **추가** |

- 메인 서버는 정의를 **전달만** 합니다. 읽은 값을 전투에 적용하고 동기화하는 일은 전투 서버 담당입니다.
- 전투 서버(GRAFTWAKE) 코드는 이번 작업에서 바꾸지 않았습니다. **바꿀 곳은 4장**에 있습니다.

## 2. 작업 이유

- 전투 서버가 체력, 이동 속도, 무기, 공격 같은 값을 기획 데이터로 받아야 합니다.
- 맵과 플레이어·몬스터는 따로 바뀌는 데이터라, 맵 안에 넣지 않고 각각 별도 오브젝트로 보냅니다.

## 3. 작업 방식

```mermaid
flowchart LR
    MJ[content/n3.v1.MapDefinition] --> M
    PJ[content/n3.v1.PlayerDef] --> M
    NJ[content/n3.v1.MonsterDef] --> M
    M[메인 서버<br/>시작할 때 읽고 검사] -->|방 시작<br/>POST /battles/setup| S
    subgraph S[BattleSetup]
        A[map_data + map_sha256<br/>기존]
        B[player_info<br/>추가]
        C[monster_info<br/>추가]
    end
    S --> BS[전투 서버<br/>적용·동기화는 전투 담당]
```

| 결정 | 이유 |
| --- | --- |
| 기획 JSON의 키를 그대로 proto 필드로 정의 (`player.proto`, `monster.proto`) | 기획 파일을 고치지 않고 읽습니다. 오타나 모르는 키가 있으면 서버 시작 때 잡힙니다 |
| 맵처럼 바이트로 감싸지 않고 메시지로 넣음 | 맵은 클라이언트까지 같은 바이트로 가야 해서 해시가 필요합니다. 이 정의는 전투 서버가 바로 읽으면 됩니다 |
| 무기·공격 종류마다 다른 값은 `optional` | 값이 0인 것과 그 종류에 없는 값을 구분합니다 |
| 폴더마다 파일은 하나 | 모든 방이 같은 정의를 씁니다. 두 개 이상이면 무엇을 보낼지 알 수 없어 서버가 시작되지 않습니다 |
| 시작한 방의 정의를 `started_rooms`에 함께 저장 | 메인 서버를 재시작하거나 기획 값을 바꿔도, 진행 중인 방은 시작할 때의 값을 그대로 받습니다 |

예비 경로 `POST /internal/battles/setup`도 같은 내용을 돌려줍니다.

## 4. 전투 서버 코드 수정 가이드 (전투 서버 담당자)

### 4.1 지금 상태와 바꿀 곳

전투 서버는 이미 플레이어·몬스터 값을 쓰고 있습니다. 다만 전달받은 값이 아니라 **자기 빌드 안의 파일**에서 읽습니다. 읽는 곳만 바꾸면 되고, 전투 계산 코드는 바꿀 필요가 없습니다.

```mermaid
flowchart TB
    subgraph now[지금]
        S1[BattleSetup 도착] --> R1[BattleRoom.Setup]
        R1 -->|맵만 사용| B1[BattleRoom.Begin]
        F1[빌드 안의 파일<br/>Resources/Balance/player.json, monster.json] -->|BalanceJson.LoadPlayer / LoadMonsters| B1
        B1 --> A1[ServerBattle 전투 계산]
    end
    subgraph next[바꾼 뒤]
        S2[BattleSetup 도착] --> R2[BattleRoom.Setup]
        R2 -->|맵| B2[BattleRoom.Begin]
        R2 -->|PlayerInfo / MonsterInfo<br/>ReadPlayer / ReadMonsters| B2
        B2 --> A2[ServerBattle 전투 계산<br/>변경 없음]
    end
    now ~~~ next
```

| 순서 | 파일 (`GRAFTWAKE/Assets/3.Script/`) | 할 일 | 필수 |
| --- | --- | --- | --- |
| 1 | `Protocol/Generated/` | N3_Server에서 `npm run proto` → `npm run proto:client` 실행. 손으로 고치지 않음 | 필수 |
| 2 | `Server/BattleRoom.cs` | 변환 함수 추가, `Begin()`의 한 줄 교체 (4.2) | 필수 |
| 3 | `Server/BattleSetupCheck.cs` | 정의가 없거나 틀리면 400으로 거절 (4.3) | 권장 |
| 4 | `Server/BattleServer.cs` | `CreateRoom` 로그에 기획 버전 추가 (4.4) | 권장 |
| 5 | `Protocol` `BattleStart`, 클라이언트 | 클라이언트도 같은 값을 써야 하면 전달 방법 정하기 (4.5) | 결정 필요 |

> **바꾸기 전에 확인: 두 쪽의 이동 속도 값이 다릅니다.** 기획 버전 표기는 같지만 값이 다릅니다 (2026-12-21 비교, 나머지 값은 모두 같음). 그대로 바꾸면 게임 속도가 눈에 띄게 느려집니다. 어느 값이 맞는지 기획에 확인하고 `content/`의 JSON을 맞춘 뒤 바꾸세요.
>
> | 이동 속도 (units/s) | 전투 서버 빌드 안 | 메인 서버 `content/` |
> | --- | --- | --- |
> | 플레이어 | 10 | 6 |
> | melee | 6.5 | 3.5 |
> | ranged | 4.5 | 2.5 |
> | laser | 3.5 | 2 |

### 4.2 `BattleRoom.cs`: 전달받은 값 쓰기

`ReadMap`과 같은 방식입니다. proto를 JSON으로 바꿔 기존 `BalanceJson` 검사를 그대로 거칩니다.

```csharp
// BattleRoom 클래스 안, ReadMap 옆에 추가
// 값이 0·false인 필드도 JSON에 남깁니다 (빠지면 PlayerBalance의 기본값 1이 들어가는 항목이 있음)
static readonly Google.Protobuf.JsonFormatter BalanceFormatter =
    new(Google.Protobuf.JsonFormatter.Settings.Default.WithFormatDefaultValues(true));

internal static PlayerBalance ReadPlayer(PlayerDef def)
{
    if (def == null) throw new System.InvalidOperationException("player_info 없음");
    return BalanceJson.ParsePlayer(BalanceFormatter.Format(def), out var error)
           ?? throw new System.InvalidOperationException($"player_info 오류: {error}");
}

internal static MonsterBalance ReadMonsters(MonsterDef def)
{
    if (def == null) throw new System.InvalidOperationException("monster_info 없음");
    return BalanceJson.ParseMonsters(BalanceFormatter.Format(def), out var error)
           ?? throw new System.InvalidOperationException($"monster_info 오류: {error}");
}
```

```diff
 // BattleRoom.Begin()
-Battle = new ServerBattle(map, BalanceJson.LoadPlayer(), BalanceJson.LoadMonsters(), stage, Random, next);
+Battle = new ServerBattle(map, ReadPlayer(Setup.PlayerInfo), ReadMonsters(Setup.MonsterInfo), stage, Random, next);
```

`BalanceJson.LoadPlayer()`·`LoadMonsters()`는 지우지 않습니다. LAN 전투, 1인 테스트, 에디터 테스트가 계속 씁니다.

### 4.3 `BattleSetupCheck.cs`: 받을 때 거절하기

4.2만 하면 정의가 없을 때 플레이어가 입장하고 씬까지 불러온 뒤 `Begin()`에서 실패합니다. 받는 시점에 거절하면 방장에게 바로 503이 갑니다. `TryVerify`의 `return true;` 앞에 넣습니다.

```csharp
try
{
    BattleRoom.ReadPlayer(setup.PlayerInfo);
    BattleRoom.ReadMonsters(setup.MonsterInfo);
}
catch (System.InvalidOperationException e)
{
    error = e.Message;
    map = null;
    return false;
}
```

- 이 검사를 넣으면 **메인 서버를 먼저 배포**해야 합니다. 정의를 보내지 않는 옛 메인 서버와는 모든 방이 400이 됩니다.
- `SameContent`는 바꾸지 않아도 됩니다. 방을 다시 시작하면 시드가 새로 만들어져 다른 내용으로 구분됩니다.
- `BattleSetup`을 직접 만드는 기존 테스트(`Assets/Tests/Editor/ServerBattleTests.cs`)에는 두 정의를 채워야 합니다.

### 4.4 `BattleServer.cs`: 로그

```csharp
// CreateRoom의 "방 생성" 로그 끝에 추가
$", 플레이어 {setup.PlayerInfo?.SourceRevision ?? "없음"}, 몬스터 {setup.MonsterInfo?.SourceRevision ?? "없음"}"
```

### 4.5 정할 것: 클라이언트 표시 값

`BattleStart`에는 맵만 있어 클라이언트는 정의를 받지 않습니다. 클라이언트가 체력 바나 이동 예측에 자기 빌드의 값을 쓴다면 서버 값과 어긋날 수 있습니다. 필요하면 `battle.proto`의 `BattleStart`에 같은 메시지를 추가하는 방법이 있습니다.

### 4.6 들어 있는 값

| 메시지 | 내용 |
| --- | --- |
| `PlayerDef` | `Health` `Movement` `Stamina` `Dash` `WeaponSwitchSeconds` `UnlimitedReserveAmmo` `Weapons`(rifle·shotgun·blade) `FleshPickup` `Revive` `Rage` `TeamDistance` `Ultimate` |
| `MonsterDef` | `Common`(공통 값) `Monsters`(melee·ranged·laser·charger·grabber: 체력, 속도, 사거리, `Attack`, 전투 동작 `Actions`) |

필드별 번호와 형식은 메인 서버 Swagger(`/docs`)의 `POST /internal/battles/setup`에서 볼 수 있습니다.

## 5. 메인 서버·기획 데이터 수정 가이드

```mermaid
flowchart TD
    Q{무엇을 바꾸나?} -->|값만| V[content JSON 수정]
    Q -->|무기·몬스터 종류 추가<br/>기존 키만 사용| V
    Q -->|새 키 추가| P[player.proto 또는 monster.proto에<br/>새 번호로 필드 추가]
    P --> G[npm run proto<br/>npm run docs:openapi]
    G --> V
    V --> K[npm run content:check<br/>npm test]
    K --> D[메인 서버 재시작<br/>새 방부터 적용]
    G -->|전투 서버가 새 값을 쓰려면| U[npm run proto:client<br/>BalanceJson.cs에 같은 이름 필드 추가]
```

| 하려는 일 | 고칠 파일 |
| --- | --- |
| 수치 변경 | `content/n3.v1.PlayerDef/*.json`, `content/n3.v1.MonsterDef/*.json` |
| 새 키 | `proto/n3/v1/player.proto`, `monster.proto`. 이미 쓰는 번호는 바꾸거나 재사용하지 않음 |
| 내용 검사 추가 (예: 체력 0 금지) | `src/content/battleDefs.ts`의 `checkBattleDefs` |
| 방마다 다른 정의 보내기 | `src/content/battleDefs.ts`의 `battleDefs`. 지금은 모든 방이 같은 파일을 씀 |
| Swagger 설명 | `src/http/openapi.ts`의 `BATTLE_SETUP_GUIDE`, `FIELD_NOTES`. 고친 뒤 `npm run docs:openapi` |

방 시작부터 전송까지의 코드 흐름입니다.

```mermaid
sequenceDiagram
    participant I as index.ts
    participant C as content/store.ts
    participant R as matchmaking/rooms.ts
    participant P as battle/setupPush.ts
    participant B as 전투 서버
    participant D as startedRooms.ts
    I->>C: loadContent (시작할 때 한 번)
    C->>C: checkMaps, checkBattleDefs
    Note over R: 방장이 시작
    R->>R: battleMaps(), battleDefs(content)
    R->>P: toBattleSetup(room)
    P->>B: POST /battles/setup
    B-->>P: 200 ack (맵 해시)
    R->>D: 방 저장 (맵·플레이어·몬스터 바이트)
```

## 6. 작업 결과

| 파일 | 내용 |
| --- | --- |
| `proto/n3/v1/player.proto`, `monster.proto` | 새 메시지 |
| `proto/n3/v1/internal.proto` | `BattleSetup`에 필드 10, 11 추가 |
| `src/content/battleDefs.ts` | 보낼 정의 고르기, 내용 검사(파일 개수, 빈 id, 겹치는 id) |
| `src/content/store.ts` | 위 검사 호출 |
| `src/matchmaking/rooms.ts`, `startedRooms.ts` | 방 시작 때 정의를 넣고, 저장·복구 |
| `src/battle/setupPush.ts` | 전송 로그에 `playerInfo`, `monsterInfo`(기획 버전) 추가. 전송 방식은 그대로 |
| `src/http/openapi.ts`, `docs/openapi.json` | Swagger: `/internal/battles/setup`에 구성 표와 응답 예시, 필드 설명, optional 표시 |
| `test/battleDefs.test.ts` 외 | 전달·누락·실패·복구 테스트. 기존 테스트의 내용은 바꾸지 않고 추가만 함 |

확인 결과 (2026-12-21)

- 타입 검사 오류 0개. `npm run build`와 Docker 이미지 빌드 성공.
- 빌드한 이미지로 전투 정보를 만들어 확인: 전체 11,553바이트(맵 10,500바이트), 무기 3종과 몬스터 3종이 들어 있음.
- `npm test`: 141개 모두 통과. `npm run content:check` 문제 없음.
- 격리된 Docker 환경에서 실제 전투 서버 이미지(`n3-battle:local`)로 전송: 첫 시도에 200과 ack를 받고 방이 만들어짐 (9장 로그).
- 전투 서버로 들어간 요청 본문을 그대로 저장해 새 C# 생성 코드와 GRAFTWAKE의 `Google.Protobuf.dll`로 읽음: 맵 해시 일치, 플레이어·몬스터 값 정상.
- 4.2의 변환 코드: 임시 .NET 프로젝트에서 GRAFTWAKE의 `BalanceJson.cs`와 함께 컴파일해 실행. 전송된 값을 변환한 결과가 기획 JSON을 직접 읽은 결과와 같음. Unity API는 대체 코드로 돌렸습니다.
- 확인하지 않은 것: Unity 빌드, 4.3·4.4 코드의 컴파일, 바꾼 값으로 실제 전투 진행.

## 7. 실제 환경에서 기대 결과

- 방을 시작하면 전투 서버가 받는 `BattleSetup`에 맵, 플레이어, 몬스터가 함께 들어옵니다.
- 새 C# 코드로 빌드하지 않은 전투 서버도 계속 동작합니다. 모르는 필드는 Protobuf가 무시합니다. 그래서 지금은 배포 순서가 상관없습니다. 4장을 적용한 전투 서버를 배포할 때는 메인 서버를 먼저 배포합니다.
- 기획 값은 JSON을 고치고 메인 서버를 다시 시작하면 새 방부터 적용됩니다.

## 8. 예상되는 문제

| 문제 | 내용 | 대응 |
| --- | --- | --- |
| **이동 속도 값이 서로 다름** | 전투 서버 빌드 안의 값과 `content/`의 값이 다릅니다 (4.1) | 전투 서버가 전달받은 값을 쓰기 전에 기획에 확인 |
| (해결됨, 2026-12-29: `MapDefinition.map`으로 간단 형식을 읽고 메인 서버가 보냄. [BATTLE_STAGE_MAPS.md](BATTLE_STAGE_MAPS.md)) 1-2 맵을 메인 서버가 보내야 할 때 | `GRAFTWAKE_stage_01_02.json`은 `MapDefinition`이 아니라 전투 서버의 방 웨이브 형식(`StageMapJson`)이라 메인 서버가 시작되지 않았고, 2026-12-21에 `content/`에서 삭제했습니다. 전투 서버는 같은 내용의 파일을 빌드 안(`Resources/Balance/stage_01_02.json`)에서 읽으므로 전투에는 영향이 없습니다 | 메인 서버가 보내야 하면 `MapDefinition` 형식으로 다시 만들거나 별도 메시지를 정의. 같은 파일을 다시 넣으면 서버가 시작되지 않음 |
| 기획이 새 키를 추가 | proto에 없는 키면 서버가 시작되지 않습니다 | 해당 `.proto`에 필드를 추가하고 `npm run proto` 실행. 이미 쓰는 필드 번호는 바꾸지 않기 |
| ack는 맵만 확인 | `map_sha256`은 맵만 확인합니다. 플레이어·몬스터를 제대로 읽었는지는 ack로 알 수 없습니다 | 필요하면 전투 서버에서 null과 값을 검사해 400으로 거절 |
| 이 기능 배포 전에 시작된 방 | 저장된 정의가 없어 두 필드가 비어 있습니다 | 전투 서버에서 null 처리. 최대 1시간 뒤 사라짐 |

## 9. 확인하는 법

```sh
npm run content:check                                  # 기획 JSON 검사
node --import tsx --test test/battleDefs.test.ts       # 플레이어·몬스터 전달 (DB 불필요)
npm test                                               # 전체 (MongoDB 필요)
```

### 로그

메인 서버(`logs/main`): `playerInfo`, `monsterInfo`에 보낸 기획 버전이 나옵니다. 보내지 않았으면 `없음`입니다.

```text
"bytes":11563,"mapSha256":"4d56e326634362dc","playerInfo":"player-v0.5","monsterInfo":"monster-v0.24","attempts":1,"msg":"battle setup pushed: 전투 서버 확인(ack) 완료, 방 STARTED"
```

전투 서버(`logs/battle`): 같은 `room_id`와 해시로 받은 것을 확인합니다.

```text
[BattleServer] 방 생성(밀어 넣기): <room_id> #1, 참가자 chk_p1, chk_p2, 시드 329273744, 맵 stage_01_01 (10500바이트, sha256 4d56e326634362dc…)
[SetupReceiver] 응답 200 (확인 완료): 방 <room_id> #1, ack sha256 4d56e326634362dc…
```

전투 서버 로그에는 아직 플레이어·몬스터가 나오지 않습니다. 4.4를 적용하면 나옵니다.
