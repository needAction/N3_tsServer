# 생존 신호(presence): 대기방·전투방 정리 기준

> 작성일: 2026-12-16 · 대상: 메인 서버·전투 서버·클라이언트 작업자
> 관련 커밋
> - N3_Server: `d4cd698` `69c909b` `4296aaf` `0a8ec93` `5f018c3`
> - GRAFTWAKE: `dbb1e07`(송신부) `af3bab6`(버전 호환·종료 경로)
>
> 선행 문서: [BATTLE_SETUP_PUSH.md](BATTLE_SETUP_PUSH.md), [BATTLE_SETUP_E2E_AND_LOGS.md](BATTLE_SETUP_E2E_AND_LOGS.md)

## 1. 한눈에 보기

| 항목 | 이전 | 지금 |
|---|---|---|
| 대기방 정리 | 15초 동안 아무 요청도 없으면 정리. 방 목록·초대 조회도 "살아 있음"으로 쳤음 | **`/rooms/mine` 등 방 요청만** 생존 신호로 침. 10초 끊기면 정리, 250ms마다 검사 |
| 전투방 정리 | 결과·무산 보고가 없으면 **1시간** 뒤 정리 | 전투 서버가 2초마다 상태를 보고. 끊기면 **준비 중 10초 / 전투 중 60초** 뒤 정리 |
| 전투 서버 상태 구분 | 없음 | `PREPARED(1)` 준비 중 / `RUNNING(2)` 실제 전투 |
| "방 없음" 응답 | 내부 API 404는 모두 `NOT_FOUND(3)` | 시작된 방이 없으면 **`BATTLE_NOT_FOUND(7)`**, 경로가 없으면 `NOT_FOUND(3)` |
| 전투 서버가 404를 받을 때 | 모든 404를 "방 만료"로 보고 `맵 로드 실패`로 방을 닫음 | `7`이면 "만료 종료", 그 밖의 404는 "구버전 메인 서버"로 보고 **전투 계속** |

확인 결과 (2026-12-16)
- N3_Server: `npm test` 130개 통과, `tsc`(소스·테스트) 오류 0개, `npm run build` 성공
- GRAFTWAKE: 전투 서버·클라이언트 C# 컴파일 오류 0개
- Docker에서 실제로 돌려 보는 확인은 아직 하지 않았습니다 (7장).

## 2. 왜 했나 (작업 이유)

1. **끝난 전투방이 1시간 동안 남았다.** 전투 서버가 죽거나 결과 보고를 못 하면 메인 서버는 그 방이 끝났는지 알 수 없었습니다. 그동안 방 번호와 MongoDB `started_rooms` 사본이 남았습니다.
2. **대기방이 너무 늦게 정리됐다.** 로비에서 방 목록만 보고 있어도 "살아 있음"으로 쳐서, 실제로 방 화면을 떠난 사람이 방에 남았습니다.
3. **"준비 완료"와 "실제 전투 중"을 구분해야 했다.** 준비 단계(맵·씬 로드)는 짧게 끊겨도 곧바로 정리하는 게 맞습니다. 하지만 실제로 싸우는 중인 판을 잠깐의 네트워크 흔들림으로 날리면 안 됩니다.
4. **배포하면 모든 전투가 끝날 수 있었다 (가장 급했던 이유).**
   - 전투 서버의 송신부(`dbb1e07`)가 먼저 GRAFTWAKE Dev에 들어갔습니다.
   - 메인 서버에 수신 API가 없으면 404가 돌아오고, 전투 서버는 그걸 "방 만료"로 보고 방을 닫았습니다.
   - 그래서 두 저장소의 버전이 어긋나는 것만으로 **모든 판이 시작 2초 안에 끝나는** 상태였습니다.

## 3. 어떻게 했나 (작업 방식)

### 3.1 전체 흐름

```mermaid
sequenceDiagram
    autonumber
    participant C as 클라이언트(2명)
    participant M as 메인 서버
    participant B as 전투 서버
    C->>M: /rooms/mine (1~3초마다, 대기방 생존 신호)
    C->>M: 방장 시작
    M->>B: BattleSetup 밀어 넣기 → ack
    Note over M: 방 STARTED (아직 감시 안 함, 1시간 정책)
    C->>B: 접속 · BattleReady
    loop 2초마다 (방별)
        B->>M: POST /internal/battles/presence {room_id, PREPARED}
    end
    Note over M: 첫 보고부터 감시 시작 (준비 중 10초)
    B->>B: 모두 준비 → InBattle
    loop 2초마다
        B->>M: presence {room_id, RUNNING}
    end
    Note over M: 전투 중 기준 60초
    alt 정상 종료
        B->>M: /internal/battles/result 또는 /abort
        Note over M: 방 정리
    else 보고 끊김
        Note over M: 10초/60초 지나면 방·계정 연결·started_rooms 정리
    end
```

### 3.2 메인 서버의 전투방 상태와 정리 기준

```mermaid
stateDiagram-v2
    [*] --> 감시전: 방 STARTED
    감시전 --> 준비중: 첫 presence(PREPARED)
    감시전 --> 전투중: 첫 presence(RUNNING)
    준비중 --> 전투중: presence(RUNNING)
    전투중 --> 전투중: 늦게 온 PREPARED (되돌리지 않음)
    감시전 --> 정리: 시작 후 1시간 (기존 정책)
    준비중 --> 정리: 마지막 보고 후 10초
    전투중 --> 정리: 마지막 보고 후 60초
    준비중 --> 정리: result / abort
    전투중 --> 정리: result / abort
    정리 --> [*]
```

- **감시 전**: 한 번도 보고하지 않은 방은 예전처럼 1시간 정책을 따릅니다. presence를 보내지 않는 옛 전투 서버와 같이 쓸 수 있게 하기 위해서입니다.
- **정리**: 메모리의 방과 계정·방 연결, MongoDB `started_rooms` 사본을 지웁니다.
  - 정리할 때 로그를 남깁니다: `[rooms] 전투 서버 생존 신호 끊김으로 방 정리: 방 … #…, 단계 running, 마지막 신호 60초 전`
  - 사본 삭제에 실패하면 로그만 남깁니다. 남은 사본은 MongoDB TTL이 정리합니다.
- **되살리지 않음**: 이미 정리된 방에 늦게 보고가 오면 `404 + BATTLE_NOT_FOUND(7)`를 돌려줍니다.
- **판단 기준 시각**: 메인 서버가 **받은 시각**으로 계산합니다. 두 서버 시계가 달라도 영향이 없습니다.

### 3.3 전투 서버가 응답을 처리하는 방식 (`BattleServer.UpdatePresence`)

```mermaid
flowchart TD
    S[presence 전송 2초 간격, 요청당 1초 제한] --> R{응답}
    R -->|204| OK[정상]
    R -->|404 + BATTLE_NOT_FOUND 7| X[CloseExpiredRoom<br/>클라이언트에 BattleEnd:<br/>서버 연결이 끊겨 전투가 종료되었습니다<br/>abort 보고 안 함]
    R -->|404 그 밖 · 본문 없음 · NOT_FOUND 3| V[구버전 메인 서버로 판단<br/>그 방 presence만 중단<br/>경고 로그 1회 · 전투 계속]
    R -->|409 · 5xx · 연결 실패| T[다음 주기에 다시 시도]
```

- `CloseExpiredRoom`은 `FailLoading`(맵·씬 준비 실패 전용)과 따로 만들었습니다.
- 그래서 presence 만료로 닫혀도 `맵 로드 실패` 로그와 `LoadFailed` 무산 보고가 더는 나오지 않습니다.

### 3.4 대기방 생존 신호 (클라이언트 → 메인 서버)

| 요청 | 접속 기록 갱신 | 방 생존 신호 | 이유 |
|---|---|---|---|
| `/rooms/mine`, `/rooms/create`, `/rooms/join`, `/rooms/ready`, `/rooms/start`, `/rooms/leave`, `/rooms/battle-ticket`, `/invites/accept` | O | O | 방 화면에서 하는 요청 |
| `/rooms` (목록), `/invites`, `/invites/list` | O | **X** | 로비 화면. 방을 떠난 사람을 붙잡아 두지 않기 위해 |

- 10초 동안 방 생존 신호가 없으면 정리합니다.
  - 방장이 끊기면 방을 지웁니다.
  - 참가자만 끊기면 참가자만 내보내고 준비 상태도 지웁니다.
- 검사는 요청이 올 때마다 하고, 요청이 없어도 서버 타이머가 **250ms마다** 합니다.
- 전투방 생존은 클라이언트 요청으로 늘어나지 않습니다. 전투 서버 보고만 인정합니다.

### 3.5 왜 이 방식인가 (결정과 이유)

| 결정 | 이유 | 고려했지만 택하지 않은 것 |
|---|---|---|
| 전투 서버가 **보내는(push)** 생존 신호 | 메인 서버는 전투 서버 쪽 방 상태를 볼 수 없습니다. 상태를 아는 쪽이 알리는 게 단순합니다 | 메인 서버가 전투 서버에 물어보기(poll): 전투 서버에 새 API와 포트 노출이 필요 |
| PREPARED / RUNNING **두 단계** | 준비 실패는 빨리 정리하고, 진행 중인 판은 짧은 단절을 견디게 하려고 | 한 가지 시간만 쓰기: 짧으면 판이 날아가고, 길면 실패한 방이 오래 남음 |
| **10초 / 60초** | 2초 간격이면 10초는 보고 4~5번을 놓친 것이라 "죽었다"고 볼 만합니다. 60초는 VM 간 일시 장애나 메인 서버 재시작(시작 방 복구 포함)을 견디는 여유입니다 | 30초 같은 하나의 값 |
| **첫 보고부터 감시** | presence가 없는 옛 전투 서버와 섞여 있어도 판이 끊기지 않게 하려고 | STARTED 직후부터 감시: 옛 전투 서버와 섞이면 모든 판이 10초 뒤 정리됨 |
| `BATTLE_NOT_FOUND(7)` **새 오류 코드** | "방 없음"과 "API 없음"이 둘 다 404였습니다. 구분하지 않으면 버전이 어긋났을 때 정상 판을 닫습니다 | 메시지 문자열로 구분: 문구만 바뀌어도 깨짐 (Protobuf enum이 계약) |
| 구버전 404면 **그 방 presence만 중단하고 전투 계속** | 버전 불일치로 판을 닫는 것보다, 예전 정책(1시간)으로 돌아가는 편이 안전합니다 | 닫기: 배포 실수 하나로 모든 판 종료 |
| 만료 종료 때 **abort를 보내지 않음** | 메인 서버에 이미 방이 없어 보내도 "이미 정리됨" 로그만 늘어납니다 | |
| 메인 서버의 **받은 시각**으로 판단 | 두 서버 시계 차이에 영향을 받지 않습니다 | 보고 안에 시각 넣기 |

## 4. 결과

### 4.1 바뀐 파일

| 저장소 | 파일 | 내용 |
|---|---|---|
| N3_Server | `proto/n3/v1/internal.proto` | `BattlePresencePhase`, `BattlePresence` |
| N3_Server | `proto/n3/v1/common.proto` | `ERROR_CODE_BATTLE_NOT_FOUND = 7` |
| N3_Server | `src/matchmaking/rooms.ts` | `reportBattlePresence`, `expirePresence`, 단계별 만료 상수, 대기방 생존 신호 분리, 정리 로그 |
| N3_Server | `src/http/routes/internal.ts` | `POST /internal/battles/presence`, 방 없음 → `BATTLE_NOT_FOUND` |
| N3_Server | `src/http/routes/rooms.ts` | 250ms 만료 타이머, 목록·초대 조회는 방 생존 신호에서 제외 |
| N3_Server | `src/http/openapi.ts`, `docs/openapi.json`, `README.md` | API 문서 |
| N3_Server | `docs/DEPLOYMENT.md`, `docs/BATTLE_SETUP_PUSH.md`, `docs/BATTLE_SETUP_E2E_AND_LOGS.md`, `docs/PROJECT_AUDIT.md` | 배포 순서, 재시작 복구 한계, 예상 문제 |
| N3_Server | `test/battlePresence.test.ts`, `test/roomPresence.test.ts` 외 | 아래 4.2 |
| GRAFTWAKE | `Server/BattleServer.cs` | presence 송신(`UpdatePresence`), `CloseExpiredRoom`, 구버전 대응 |
| GRAFTWAKE | `Server/MainServerApi.cs` | `BattlePresenceSchedule`(2초 간격·중복 방지), `ReportPresenceAsync`가 `(상태, ErrorCode)` 반환 |
| GRAFTWAKE | `Protocol/Generated/*` | 생성 코드 갱신 |

### 4.2 테스트로 보장하는 것 (N3_Server)

| 구분 | 내용 |
|---|---|
| 오류 코드 | 없는 전투방 → `BATTLE_NOT_FOUND`, 없는 내부 경로 → `NOT_FOUND` |
| 입력 검사 | 인증 오류, 잘못된 단계, 빈 ID, 없는 방, 대기방 보고 거절. 공개 포트에는 presence API 없음 |
| 단계 | PREPARED와 RUNNING 구분. 늦은 PREPARED가 RUNNING의 60초 기준을 되돌리지 않음 |
| 경계값 | 준비 중 10초에 정리. 전투 중 59.9초까지 유지, 60초에 정리 |
| 되살림 방지 | 만료·종료된 방을 늦은 보고로 되살리지 않음. 만료된 계정이 다시 접속해도 이전 방이 살아나지 않음 |
| 호환 | 한 번도 보고하지 않은 방은 1시간 정책 유지 |
| 분리 | 클라이언트 요청은 전투방 생존 시간을 늘리지 않음. 로비 목록 조회는 대기방 생존 시간을 늘리지 않음 |
| 안정성 | 이전 전투방 정리가 같은 계정의 새 대기방 연결을 지우지 않음. 저장소 삭제 실패도 예외 없이 처리. 요청이 전혀 없어도 타이머로 정리 |
| 대기방 | 10초 경계에서 방장 방 정리. 참가자만 끊기면 참가자만 퇴장 |

## 5. 실제 환경(클라우드)에서 기대 결과

- 정상 판: 메인 서버 로그에 `전투 서버 상태 수신`이 단계가 바뀔 때만 한 번씩 남습니다(PREPARED → RUNNING). 2초마다 남지 않습니다.
- 전투 서버가 죽거나 컨테이너를 교체하면 준비 중인 방은 10초, 전투 중인 방은 60초 뒤 메인 서버에서 정리됩니다. 정리할 때 로그가 남습니다.
- 메인 서버만 재시작하면 시작된 방은 MongoDB에서 되살아나고, 전투 서버의 다음 보고(2초 이내)부터 다시 감시합니다. 진행 중인 판은 끊기지 않습니다.
- 로비에서 방 목록만 보는 사람은 방에 붙잡히지 않습니다. 방을 떠나면 10초 안에 정리됩니다.
- 메인 서버를 먼저 배포하면 버전이 섞이는 동안에도 판이 끊기지 않습니다.

## 6. 앞으로 주의할 점

### 6.1 배포

```mermaid
flowchart LR
    A[1. 메인 서버 배포<br/>presence API + 오류 코드 7] --> B[2. 전투 서버 이미지 교체<br/>presence 송신]
    B --> C[3. 로그 확인<br/>전투 서버 상태 수신 PREPARED→RUNNING]
```

- **메인 서버를 먼저 배포합니다** ([DEPLOYMENT.md](DEPLOYMENT.md)). 거꾸로 해도 이제 판이 닫히지는 않습니다. 대신 그 방들은 presence 없이 1시간 정책으로 돌아가고, 전투 서버 로그에 `생존 신호 API가 없습니다 (버전 불일치)`가 남습니다.
- `common.proto`가 바뀌었으므로 전투 서버와 클라이언트를 **새로 빌드한 이미지**를 써야 합니다. 생성 코드는 `npm run proto` → `npm run proto:client`로만 갱신합니다.

### 6.2 코드를 고칠 때

| 주의 | 이유 |
|---|---|
| 내부 API의 `'battle not found'` **문구를 바꾸지 말 것** | 지금 `src/http/routes/internal.ts`의 오류 처리기는 `MatchError(404)`의 **메시지 문자열**이 `'battle not found'`일 때만 코드 `7`을 붙입니다. 문구가 바뀌면 `NOT_FOUND(3)`가 나가고, 전투 서버는 "구버전"으로 보고 presence를 멈춥니다(판은 계속되지만 감시가 사라짐). 7.1에서 개선 제안 |
| 전투 서버에서 presence 만료를 `FailLoading`으로 처리하지 말 것 | `FailLoading`은 맵·씬 준비 실패 전용입니다(`LoadFailed` 무산 보고). 만료는 `CloseExpiredRoom`을 씁니다 |
| 새 클라이언트 요청을 추가하면 **방 생존 신호인지 정할 것** | `routes/rooms.ts`의 `player(req, false)`가 "생존 신호 아님"입니다. 로비 화면용 요청이 방을 붙잡지 않게 해야 합니다 |
| 클라이언트는 방 화면에서 **1~3초마다** `/rooms/mine`을 부를 것 | 10초 기준이라 3초보다 길게 비우면 방에서 빠질 수 있습니다 |
| 만료 시간 값은 코드 상수 | `BATTLE_PRESENCE_PREPARED_TIMEOUT_MS`(10초), `BATTLE_PRESENCE_RUNNING_TIMEOUT_MS`(60초), 대기방 `PRESENCE_TIMEOUT_MS`(10초). 바꾸면 테스트(경계값)와 OpenAPI·README 문구도 같이 바꿉니다 |

### 6.3 알려진 한계

| 한계 | 영향 | 지금의 대응 |
|---|---|---|
| 전투 중 60초 넘게 메인↔전투 통신이 끊김 | 메인 서버가 방을 지워, 그 판의 **결과가 저장되지 않음** (`saveBattleResult` 404). 협동 게임이라 전적은 없지만 결과 기록은 사라짐 | 로그로 확인 (`생존 신호 끊김으로 방 정리` + 같은 room_id의 전투 서버 오류) |
| 전투 서버 재시작 | 메모리의 방과 진행 상태를 잃음. 클라이언트 재접속은 약 3회, 1초 간격이라 보통 복구되지 않음 | 플레이어는 로비로 돌아가 새로 시작. 메인 서버는 10초/60초 뒤 정리 |
| 메인 서버 1대, 메모리 기준 | 서버를 여러 대로 늘리면 방·생존 기록이 나뉨 | 지금 구조는 1대 전제 (README) |
| 250ms마다 모든 방·접속 기록을 훑음 | 방·접속자 수가 아주 많아지면 CPU 사용 증가 | 지금 규모(2인 방)에서는 문제없음. [PROJECT_AUDIT.md](PROJECT_AUDIT.md) 4장 참고 |
| presence 상태는 메모리에만 있음 | 메인 서버 재시작 직후 잠깐(다음 보고 전까지) 감시가 비어 있음 | 2초 안에 다음 보고로 복구 |

## 7. 추후 필요할 수 있는 것

1. **실제 환경에서 확인하기**: 메인·전투 서버를 새로 빌드해 Docker에 배포한 뒤 아래를 확인합니다. 이번에는 코드 테스트와 컴파일까지만 확인했습니다.
   - 정상 판에서 `전투 서버 상태 수신`(PREPARED → RUNNING)
   - `docker stop n3-battle` 뒤 10초/60초 정리 로그
   - 구버전 메인 서버 + 새 전투 서버 조합에서 판이 계속되는지
2. **오류 코드를 메시지 문자열이 아니라 코드로 붙이기**: `MatchError`에 `code` 인자를 추가해 `getStartedRoom`·`reportBattlePresence`·`saveBattleResult`가 직접 `BATTLE_NOT_FOUND`를 지정하게 합니다. 6.2의 첫 주의점이 사라집니다.
3. **만료 후 결과 받기**: 만료로 지운 방을 짧은 기간(예: 10분) "정리됨" 기록으로 남겨 두고, 그 사이 온 결과는 저장하는 방법. 6.3의 결과 유실을 줄입니다.
4. **만료 시간을 환경 변수로**: 클라우드 구성(VM 분리 여부)에 따라 60초가 짧거나 길 수 있습니다. `BATTLE_PRESENCE_RUNNING_TIMEOUT_MS` 등을 설정으로 빼는 것을 검토합니다.
5. **전투 서버 재시작 복구가 필요해지면**: 클라이언트 재접속 횟수·간격을 늘리거나 전투 서버가 진행 상태를 저장해야 합니다. 지금은 "재시작 = 판 종료"가 기준입니다.
6. **감시 지표**: `생존 신호 끊김으로 방 정리`와 `버전 불일치` 로그 횟수를 모니터링하면 전투 서버 장애와 배포 실수를 바로 알 수 있습니다.

## 8. 로그로 확인하는 법

```sh
# 메인 서버 (로컬 Docker: logs/main, 클라우드: /app/logs)
grep -E "전투 서버 상태 수신|생존 신호 끊김" logs/main/main-$(date +%F).log

# 전투 서버
grep -E "메인 서버에서 방이 정리되어|생존 신호 API가 없습니다|상태 보고 재시도" logs/battle/battle-$(date +%F).log
```
