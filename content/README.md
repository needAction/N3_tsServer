# 기획 콘텐츠 (JSON)

메인 서버가 **시작할 때 한 번 읽는** 기획 데이터입니다. 방이 시작되면 메인 서버가 첫 스테이지의 맵 전부를 `MapDefinition` 바이트와 sha256 으로 전투 서버에 밀어 넣고(`BattleSetup`), 씬이 바뀔 때 다음 스테이지의 맵 전부를 줍니다.

## 규칙

```text
content/
└─ <메시지 전체 이름>/          예: n3.v1.StageDefinition
   └─ <이름>.json               예: stage_1.json
```

- 폴더 이름은 `.proto`(이 저장소 `proto/`)에 정의된 메시지의 전체 이름(패키지 포함)입니다.
- 파일 하나가 메시지 하나이고, 내용은 Protobuf 표준 JSON 형식입니다. GRAFTWAKE `Content/`와 같은 규칙입니다.
  - 필드 이름은 lowerCamelCase (`wave_id` → `waveId`), enum은 이름 문자열, int64는 문자열.
- 폴더에는 `.json` 파일만 둡니다.

## 검사

- `npm run content:check`: 서버를 띄우지 않고 모든 JSON을 검사합니다. 문제가 있으면 파일 이름과 이유를 모두 보여 줍니다.
- 서버 시작 때도 같은 검사를 합니다. 하나라도 틀리면 **서버가 시작되지 않습니다**.
- `npm test`(CI 포함)에도 이 폴더 검사가 들어 있어, 틀린 JSON은 병합 전에 걸립니다.

### 맵(`n3.v1.MapDefinition`) 내용 검사

형식 검사 다음에 맵 내용을 확인합니다 (`src/content/mapCheck.ts`).

**파일 이름 규칙** (하나라도 어긋나면 서버가 시작되지 않습니다)

- `stage_<스테이지 2자리>_<방 2자리>.json` (예: `stage_01_02.json`), 마지막 스테이지는 `stage_boss.json`. 파일 이름과 안의 `mapId`가 같아야 합니다.
- 스테이지와 방 번호는 `01`부터 빠짐없이 이어져야 합니다. `stage_boss`는 항상 맨 뒤이고 없어도 됩니다.
- 앞의 번호(스테이지)가 바뀌면 씬이 바뀝니다. 파일을 추가하면 서버 코드를 고치지 않아도 순서에 들어갑니다.

**내용 형식은 두 가지**입니다. 상세 형식(지금 `stage_01_01`)은 아래 표를, 간단 형식(`{ "map": { ... } }`, 나머지 파일)은 다음을 확인합니다: `waveCount`와 웨이브 개수, 웨이브 번호 순서, 웨이브마다 몬스터가 있음, `spawnCount` 1 이상, `anchorName` 있음, `monsterType`이 `monster.json`의 `id`에 있음.

| 구분 | 항목 | 결과 |
| --- | --- | --- |
| **오류** (서버 시작 안 됨) | `mapId` 비어 있음, 여러 파일에 같은 `mapId` | 전투 서버가 맵을 거절하거나 맵을 구분할 수 없음 |
| | `guideReview.mapMetadata.mapId` 값이 `mapId`와 다름 | |
| | `playerCount`에 2명(전투 방 인원)이 포함되지 않음, min > max | |
| | `startPolicy.requiredPlayers`가 1~2가 아님 (방 시작 인원. 기획 v08은 1: 먼저 들어온 생존자 1명으로 시작, 씬 전환만 2명) | |
| | 웨이브 번호가 1부터 차례가 아님, `totalCount` 0 | |
| | `validation.normalWaveTotals`·`normalPlannedSpawnCount`가 웨이브 값과 다름 | |
| | `worldUnitToMeters`가 0 이하 | |
| | 시작 위치 역할(role)·앵커 중복, 역할 빈 값 | |
| | 압박 스폰 앵커 빈 값·중복, `spawnPointCount`와 앵커 개수가 다름 | |
| **경고** (시작은 됨) | 씬, 좌표 단위, 시작 위치 앵커·좌표, 이동 가능 영역, 충돌 영역, 웨이브 스폰 좌표가 비어 있음, 압박 스폰 앵커가 임시 이름 | 아직 정해지지 않은 배치 값. 채우면 경고가 사라짐 |

경고는 `npm run content:check`와 서버 시작 로그(`[content] 경고:`)에 나옵니다. 위치·영역은 proto 타입이 정해지면 형식 검사를 더합니다 (`docs/BATTLE_STRUCTURE_REVIEW.md` 3.1).

### 플레이어(`n3.v1.PlayerDef`)·몬스터(`n3.v1.MonsterDef`) 내용 검사

모든 방이 같은 정의를 쓰므로 폴더마다 파일을 **하나만** 둡니다 (`src/content/battleDefs.ts`).

- **오류**: 파일이 두 개 이상, `weapons`·`monsters`가 비어 있음, `id`가 비었거나 겹침, 몬스터의 `actions`에 다섯 동작 중 빠진 것이 있음
- **경고** (시작은 됨): 동작의 애니메이션이 아직 없음 (`{}`)

몬스터 전투 동작(`monsters[].actions`)은 종류마다 다섯 가지를 모두 적습니다.

| 키 | 뜻 |
| --- | --- |
| `idle` | 대기 |
| `run` | 이동·추적 |
| `warningSigns` | 전조증상. 공격 시작부터 판정(발사) 전까지 |
| `attack` | 공격 판정(발사)과 그 뒤 회복 |
| `death` | 사망 |

- 값은 `{ "animations": ["Unity Animator 상태 이름"] }`입니다. 아직 정하지 않았으면 `{}`로 둡니다.
- 여러 개면 `attack`·`warningSigns`는 이어서 재생하는 순서, `death`는 쓰러지는 방향에 따라 고르는 후보입니다.
- 전조 시간은 따로 적지 않습니다. `attack` 수치의 `windupSeconds`(없으면 `trackingSeconds` + `directionLockedSeconds`)를 씁니다.

- 정의 파일이 없으면 서버는 시작되지만 전투 서버에 그 정의가 가지 않습니다 (`npm test`에서 잡힙니다).
- 새 키를 넣으려면 `proto/n3/v1/player.proto`·`monster.proto`에 먼저 필드를 추가하고 `npm run proto`를 실행합니다.

## 반영

- 서버 실행 중에는 다시 읽지 않습니다. 고친 뒤 메인 서버를 다시 시작(배포)하면 반영됩니다.
- 이미 시작된 방은 시작할 때 정한 맵·플레이어·몬스터 정의를 그대로 씁니다 (`started_rooms`에 저장됨).
- 콘텐츠만 바꿨다면 Unity 빌드(클라이언트, 전투 서버)는 다시 할 필요가 없습니다. 씬·프리팹·앵커 같은 Unity 리소스가 바뀌면 Unity 빌드도 필요합니다.

## 현재 상태

| 폴더 | 내용 |
| --- | --- |
| `n3.v1.MapDefinition/` | 맵(스테이지) 데이터. 구조는 `proto/n3/v1/map.proto`. 스테이지(씬) 단위로 묶어 내부 API로 전투 서버에 보냄 |
| `n3.v1.PlayerDef/` | 플레이어 정의(체력·이동·무기 등). 구조는 `proto/n3/v1/player.proto`. `BattleSetup.player_info`로 보냄 |
| `n3.v1.MonsterDef/` | 몬스터 정의(공통 값·종류별 능력치·공격). 구조는 `proto/n3/v1/monster.proto`. `BattleSetup.monster_info`로 보냄 |

- `stage_boss.json`은 아직 없습니다. 지금은 `stage_02`가 마지막 스테이지입니다.
- 전달 확인 테스트: `test/mapContent.test.ts` (방 시작 → 마지막 스테이지까지 받은 맵이 원본과 같은지)
