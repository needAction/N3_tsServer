# 전투 정보 전달 실제 확인 · 성공/실패 로그 · 로그 시간(KST)과 3일 보관

> 작성일: 2026-12-11 · 대상: 메인 서버·전투 서버·클라이언트 작업자
> 선행 문서: [BATTLE_SETUP_PUSH.md](BATTLE_SETUP_PUSH.md) (맵·시드·참가자를 전투 서버로 밀어 넣는 구조)

## 1. 요약

| 항목 | 내용 |
|---|---|
| 무엇을 했나 | ① 실제 클라이언트 빌드로 "로그인 → 방 시작 → 전투 서버 접속 → 맵 수신·해시 확인"까지 자동 확인 ② 성공·실패마다 메인/전투 서버 로그에 결과가 남게 정리 ③ 두 서버 로그에 한국 시간(KST) 표시 ④ 로그 파일을 날짜별로 남기고 3일 지나면 자동 삭제 |
| 확인 결과 | 성공 1건, 실패 5종(전투 서버 꺼짐·키 없음·틀린 키·깨진 본문·해시 불일치), 복구 1건 모두 기대대로 동작 |
| 함께 고친 버그 | 마지막으로 들어온 플레이어가 전투 시작 직후 연결이 끊기던 문제 (클라이언트, 4.3) |
| 바뀐 설정 | `LOG_DIR`(기본 `logs`, Docker `/app/logs`), `LOG_RETENTION_DAYS`(기본 3) |

## 2. 왜 했나 (작업 이유)

1. **실제 클라이언트로는 확인한 적이 없었음.** 이전 작업은 메인 서버 → 전투 서버 전달까지만 Docker에서 확인했습니다. 맵이 **클라이언트까지** 손상 없이 가는지는 실행해 보지 않았습니다.
2. **문제가 생겼을 때 로그만 보고 원인을 알아야 함.** 운영 중에는 화면을 볼 수 없습니다. 성공/실패와 그 이유가 두 서버 로그에 한 줄씩 남아야 "어느 쪽 문제인지" 바로 가릴 수 있습니다.
3. **로그에 시간이 없거나 UTC였음.** 전투 서버(Unity) 로그에는 시간이 없었고, 메인 서버는 숫자(epoch ms)였습니다. 두 서버 로그를 나란히 맞춰 볼 수 없었습니다.
4. **로그가 계속 쌓이면 디스크가 찹니다.** `docker logs`는 컨테이너를 바꾸면 사라지고, 파일은 지우지 않으면 끝없이 늘어납니다. 그래서 3일 보관으로 정했습니다.

## 3. 어떻게 했나 (작업 방식)

### 3.1 전체 흐름과 로그가 남는 곳

```mermaid
sequenceDiagram
    autonumber
    participant H as 클라이언트 A (방장)
    participant G as 클라이언트 B
    participant M as 메인 서버
    participant B as 전투 서버
    H->>M: 방 만들기
    G->>M: 방 들어가기 · 준비
    H->>M: 게임 시작 (/rooms/start)
    M->>M: 시드 생성 · 맵 선택 · sha256 계산
    M->>B: BattleSetup (맵·시드·방 번호·참가자·sha256)
    B->>B: 키 확인 → 해시 다시 계산 → 맵 읽기
    B-->>M: 200 + ack(직접 계산한 sha256)
    Note over B: 로그 ① 방 생성(밀어 넣기) ② 응답 200 (확인 완료)
    M->>M: ack 해시 비교 → 방 STARTED
    Note over M: 로그 ③ battle setup pushed (방 STARTED)
    M-->>H: 200 STARTED
    H->>B: 접속 (입장권)
    G->>B: 접속 (입장권)
    B-->>H: BattleStart (맵 바이트·sha256·방 번호)
    B-->>G: BattleStart
    Note over H,G: 클라이언트가 해시를 다시 계산해 맞을 때만 맵 사용
```

### 3.2 실패할 때 (응답별 처리)

```mermaid
flowchart TD
    S[방장 게임 시작] --> P[메인 서버 → 전투 서버 전달]
    P -->|200 + ack 해시 같음| OK[방 STARTED<br/>로그: battle setup pushed]
    P -->|응답 없음 · 5xx · 429 · ack 해시 다름| R{3번 시도했나?}
    R -->|아니오 0.3초/1초 후| P
    R -->|예| F[방 WAITING 으로 되돌림<br/>클라이언트에 503<br/>로그: push failed 포기]
    P -->|400 · 401 · 409 · 413| F2[바로 포기 다시 보내도 같음<br/>방 WAITING · 503]
    F --> C[클라이언트 문구:<br/>전투 서버에 연결하지 못해 시작하지 못했습니다]
    F2 --> C
```

| 상황 | 전투 서버 응답 | 메인 서버 처리 | 전투 서버 로그 | 메인 서버 로그 |
|---|---|---|---|---|
| 정상 | 200 + ack | 방 STARTED | `방 생성(밀어 넣기)` · `응답 200 (확인 완료)` | `battle setup pushed: 전투 서버 확인(ack) 완료, 방 STARTED` |
| 전투 서버 꺼짐·멈춤 | 없음 | 3번 시도 후 503 | (없음) | `push failed: 다시 시도` ×2 → `push failed: 포기, 방을 WAITING 으로 되돌리고 503` |
| 내부 키 없음/틀림 | 401 | 바로 503 | `내부 키가 없거나 다른 요청을 거절 (401)` | `reason: HTTP 401 … (INTERNAL_API_KEY 가 전투 서버와 다름)` |
| 본문이 BattleSetup 이 아님 | 400 | 바로 503 | `BattleSetup으로 읽을 수 없는 본문을 거절 (400)` | `reason: HTTP 400 …` |
| 맵 해시 불일치 (전달 중 손상) | 400 | 바로 503 | `전투 정보 거절 (400): … map_sha256이 map_data와 맞지 않음` · `응답 400 (거절)` | `reason: HTTP 400 …` |
| 같은 방이 다른 내용으로 진행 중 | 409 | 바로 503 | `전투 정보 거절 (409)` · `응답 409 (거절)` | `reason: HTTP 409 …` |
| 본문이 너무 큼 | 413 | 바로 503 | `응답 413 (거절): 본문이 너무 큽니다` | `reason: HTTP 413 …` |

메인 서버 로그 한 줄에는 `roomId`, `roomNo`, `players`, `bytes`, `mapSha256`(앞 16자), `attempt`, `reason` 이 함께 남습니다. 전투 서버 로그의 방 ID·해시 앞부분과 맞춰 보면 같은 요청인지 알 수 있습니다.

### 3.3 로그 시간(KST)

```text
메인 서버  {"level":30,"time":"2026-12-11T17:35:48.377+09:00", ... "msg":"battle setup pushed: ..."}
전투 서버  [2026-12-11 17:35:48.377 KST] [SetupReceiver] 응답 200 (확인 완료): 방 c4384dcd… #6, ack sha256 63ec61fe…
```

- 컨테이너에 시간대 데이터가 없어도 되도록 **UTC + 9시간**으로 직접 계산합니다 (서버 PC의 시간대 설정과 무관).
- 메인 서버: Fastify(pino) 로그의 `time` 필드와 `console.log` 앞에 붙습니다 (`src/log/time.ts`).
- 전투 서버: Unity 로그 처리기를 감싸 모든 `Debug.Log` 앞에 붙습니다 (`Assets/3.Script/Server/KstLogHandler.cs`).

### 3.4 로그 파일과 3일 보관

```mermaid
flowchart LR
    L[로그 한 줄] --> O[표준 출력<br/>docker logs]
    L --> D[날짜별 파일<br/>main-YYYY-MM-DD.log<br/>battle-YYYY-MM-DD.log]
    T[서버 시작 시 · 1시간마다] --> X{파일 날짜 ≤ 오늘 - 3일?}
    X -->|예| DEL[삭제 + 삭제 로그]
    X -->|아니오| KEEP[보관]
```

- 날짜는 **한국 날짜** 기준입니다. 예) 12-11 에는 `12-09`, `12-10`, `12-11` 만 남고 `12-08` 이전은 지웁니다.
- 지울 때 로그를 남깁니다: `보관 기간(3일) 지난 로그 파일 삭제: main-2026-12-08.log`
- 파일 쓰기가 실패해도(디스크 가득 등) 서버는 계속 돌고, 실패를 한 번만 알립니다. 표준 출력 로그는 그대로 남습니다.
- `docker logs` 쪽도 무한히 쌓이지 않게 Docker 설정으로 10MB × 3개까지만 둡니다.

| 위치 | 메인 서버 | 전투 서버 |
|---|---|---|
| 로컬 Docker | `N3_Server/logs/main/` | `N3_Server/logs/battle/` |
| 클라우드 (prod) | 볼륨 `main-logs` (`/app/logs`) | 볼륨 `battle-logs` (`/app/logs`) |
| 설정 | `LOG_DIR`(빈 값이면 파일 안 씀), `LOG_RETENTION_DAYS`(기본 3) | 같음 |

클라우드에서 보기: `docker exec n3-server ls /app/logs`, `docker exec n3-battle tail -n 100 /app/logs/battle-2026-12-11.log`

### 3.5 클라이언트 자동 확인 모드 (개발용)

실제 클라이언트 빌드(local)를 화면 없이 두 개 띄워 로비 화면과 같은 API 순서로 진행합니다. **cloud 빌드에서는 동작하지 않습니다.**

```sh
# 비밀번호는 명령줄에 남지 않게 환경 변수로 (개발 계정)
export N3_SMOKE_PASSWORD=<dev 계정 비밀번호>
cd GRAFTWAKE/Builds/Client-local
./GRAFTWAKE.exe -batchmode -nographics -n3Smoke -n3SmokeId dev_p1 -n3SmokeRole host  -logFile smoke_p1.log &
./GRAFTWAKE.exe -batchmode -nographics -n3Smoke -n3SmokeId dev_p2 -n3SmokeRole guest -logFile smoke_p2.log &
wait
grep "\[Smoke\]" smoke_p1.log smoke_p2.log
```

- host: 제목 `smoke` 방을 만들고 상대가 준비하면 시작 / guest: `smoke` 방에 들어가 준비
- 성공 시 `[Smoke] 성공 - 맵 수신(해시 확인): 방 #7, mapId stage_01_01, 10514바이트, 참가자 dev_p1, dev_p2`, 종료 코드 0
- 실패 시 `[Smoke] 실패 - <이유>`, 종료 코드 1, 방에서 나감
- 코드: `GRAFTWAKE/Assets/3.Script/Client/Testing/ClientSmokeRun.cs`

## 4. 결과

### 4.1 확인한 시나리오 (2026-12-11, 로컬 Docker + 클라이언트 빌드 2개)

| # | 시나리오 | 결과 | 근거 로그 |
|---|---|---|---|
| 1 | 정상 | ✅ 두 클라이언트 모두 맵 수신·해시 일치 | 클라 `[Smoke] 성공 …` / 전투 `응답 200 (확인 완료)`, `전투 시작` / 메인 `battle setup pushed` |
| 2 | 전투 서버 꺼짐 | ✅ 약 5.8초 뒤 503, 방 WAITING | 메인 `attempt 1·2 다시 시도` → `attempt 3 포기` / 클라 `방 시작 실패(503): 전투 서버에 연결하지 못해…` |
| 3 | 전투 서버 다시 켬 | ✅ 바로 정상 시작 | 시나리오 1과 같음 |
| 4 | 내부 키 없음 | ✅ 401 | 전투 `내부 키가 없거나 다른 요청을 거절 (401)` |
| 5 | 틀린 내부 키 | ✅ 401 | 같음 |
| 6 | 깨진 본문 | ✅ 400 | 전투 `BattleSetup으로 읽을 수 없는 본문을 거절 (400, 4바이트)` |
| 7 | 맵 해시 불일치 | ✅ 400 | 전투 `map_sha256이 map_data와 맞지 않음 (전달 중 손상)` · `응답 400 (거절)` |
| 8 | 로그 KST·파일 | ✅ | 두 서버 로그 `+09:00` / `KST`, `logs/main`, `logs/battle` 에 오늘 날짜 파일 |
| 9 | 3일 지난 파일 삭제 | ✅ (자동 테스트) | `test/logFiles.test.ts` (12-11 기준 12-07·12-08 삭제, 다른 이름 파일은 유지) |

메인 서버 자동 테스트 95개 전부 통과 (`npm test`).

### 4.2 바뀐 파일

| 저장소 | 파일 | 내용 |
|---|---|---|
| N3_Server | `src/log/time.ts` | KST 시각, pino `time`, console 앞 시각 + 파일 기록 |
| N3_Server | `src/log/files.ts` | 날짜별 로그 파일, 3일 지난 파일 삭제 (시작 시·1시간마다) |
| N3_Server | `src/http/server.ts`, `src/index.ts`, `src/config/index.ts` | 로거 연결, `LOG_DIR`·`LOG_RETENTION_DAYS` |
| N3_Server | `src/battle/setupPush.ts` | 성공/재시도/포기 로그 문구와 필드(참가자·해시) |
| N3_Server | `Dockerfile`, `docker-compose*.yml`, `.env*.example` | `/app/logs` 폴더·볼륨, docker logs 크기 제한 |
| N3_Server | `test/logFiles.test.ts` | KST·보관 기간 테스트 |
| GRAFTWAKE | `Server/KstLogHandler.cs` | 전투 서버 로그 KST + 날짜별 파일 + 3일 삭제 |
| GRAFTWAKE | `Server/SetupReceiver.cs`, `Server/BattleServer.cs` | 응답 200/거절 로그 |
| GRAFTWAKE | `Client/Testing/ClientSmokeRun.cs` | 클라이언트 자동 확인 모드 (개발용) |
| GRAFTWAKE | `Client/Battle/BattleClient.cs` | 마지막 입장자 연결 끊김 수정 (4.3) |
| GRAFTWAKE | `Content/n3.v1.TextTable/ko.json` | `room.start_error.503` 안내 문구 |
| GRAFTWAKE | `Docker/BattleServer/Dockerfile` | `/app/logs` 폴더, `LOG_DIR` |

### 4.3 확인 중 찾은 버그: 마지막 입장자 연결 끊김

```mermaid
sequenceDiagram
    participant G as 클라이언트 B (두 번째 입장)
    participant B as 전투 서버
    G->>B: 입장 요청
    B-->>G: 입장 승인 (신뢰 채널)
    B-->>G: 전투 시작 · 스냅샷 (스냅샷은 비신뢰 채널)
    Note over G: 스냅샷이 승인보다 먼저 도착하면<br/>Mirror가 "인증 전 메시지"로 보고 연결을 끊음
```

- 원인: 두 번째 플레이어가 승인되는 순간 전투가 시작돼, 비신뢰 채널의 스냅샷이 신뢰 채널의 승인보다 먼저 도착할 수 있습니다.
- 수정: 클라이언트가 스냅샷을 인증 전에도 받게 하고, 원래 있던 검사(`BattleStart` 전 스냅샷은 버림)로 거릅니다. 스냅샷은 계속 오므로 하나를 버려도 문제없습니다.
- **전투 담당자 확인 부탁**: 클라이언트 전투 네트워크 코드라 담당 영역입니다. 서버에서 "승인 후 다음 틱부터 스냅샷"으로 바꾸는 방법도 있습니다.

## 5. 실제 환경(클라우드)에서 기대 결과

- 방 시작 시 메인 서버 로그에 방마다 `battle setup pushed` 한 줄, 전투 서버 로그에 `방 생성(밀어 넣기)` · `응답 200 (확인 완료)` 두 줄이 같은 시각(±수십 ms)으로 남습니다.
- 전투 서버가 잠깐 재시작되는 동안 시작한 방은 약 6초 뒤 503 안내 문구가 뜨고, 방장이 다시 누르면 시작됩니다 (방은 WAITING으로 남아 있음).
- 로그 파일은 서버마다 하루 한 개씩 생기고, 디스크에는 최대 3~4일치만 남습니다.
- 두 서버 로그 시각이 모두 KST라 사고 시각을 그대로 맞춰 볼 수 있습니다.

## 6. 예상되는 문제와 대응

| 예상 문제 | 영향 | 대응 |
|---|---|---|
| 메인↔전투 통신 단절 | 첫 presence 이후 준비 중 10초 / 전투 중 60초 이상 단절 시 방 정리. 이후 전투 종료 결과는 방이 없어 저장되지 않음 | 메인 서버의 presence 만료 로그와 전투 서버 연결 오류를 같은 room_id로 확인 |
| presence 버전 배포 순서 | 구버전 메인 서버는 presence 경로를 모름 | 메인 서버 먼저, 전투 서버 나중에 배포. 일반 404는 해당 방 presence만 중단하고 전투 계속, `BATTLE_NOT_FOUND(7)`만 종료 |
| 전투 서버 재시작 | 메모리의 방과 진행 상태를 잃음 | 예비 setup 조회는 약 3회, 1초 간격 재접속 시도 안에 다시 붙을 때만 가능. 실패하면 로비에서 새로 시작하고 준비 중 10초 / 전투 중 60초 presence 만료로 정리 |
| 3일보다 오래된 로그가 필요함 (예: 주말 지나 장애 조사) | 원인 로그가 이미 지워짐 | `LOG_RETENTION_DAYS` 를 늘리거나, 중요한 장애는 바로 파일을 따로 복사. 장기 보관이 필요하면 로그 수집 서비스(클라우드 로깅) 도입 검토 |
| 접속자가 많아 하루 로그 파일이 매우 커짐 | 디스크 사용 증가 (3일 × 하루 크기) | 요청마다 남는 `incoming request`/`request completed` 줄이 대부분. 필요하면 로그 수준 조정 또는 크기 기준 분할 추가 |
| 디스크 가득 참 | 파일 쓰기 실패 | 서버는 계속 동작, `로그 파일 쓰기 실패` 한 번 알림. docker logs 는 남음. 디스크 경보 설정 권장 |
| 서버 PC/VM 시계가 틀림 | 로그 시각·날짜 경계가 틀림 | VM 시간 동기화(NTP) 확인. KST 계산은 UTC 기준이라 시간대 설정과는 무관 |
| 메인·전투 서버가 다른 VM | 전투 서버 7780 포트에 닿지 않으면 모든 시작이 503 | `BATTLE_SERVER_URL`·`BATTLE_SETUP_BIND` 를 사설망 주소로 (BATTLE_SETUP_PUSH.md). 메인 서버 로그 `응답 없음 (1500ms)` 이 반복되면 이 문제 |
| 내부 키를 한쪽만 바꿈 | 모든 시작 503 | 메인 서버 로그에 `INTERNAL_API_KEY 가 전투 서버와 다름` 이 그대로 찍힘. 두 서버를 같은 값으로 다시 배포 |
| 네트워크가 느려 1.5초 안에 ack 가 안 옴 | 불필요한 재시도·503 | 재시도로 대부분 흡수됨. 반복되면 `timeoutMs` 조정 |
| 볼륨을 지우고 다시 배포 | 기존 로그 삭제 | prod 는 `docker compose down -v` 를 쓰지 않음 |
| 자동 확인 모드가 실제 서비스에서 켜짐 | (없음) | cloud 빌드에서는 동작하지 않게 막아 둠 |

## 7. 직접 확인하는 방법

```sh
cd N3_Server
docker compose --profile battle up -d --build              # 메인·전투 서버 배포 (로컬)
# 클라이언트 자동 확인: 3.5 명령

# 성공/실패 로그 보기
grep "battle setup" logs/main/main-$(date +%F).log
grep -E "SetupReceiver|방 생성|거절" logs/battle/battle-$(date +%F).log

# 실패 확인: 전투 서버를 끄고 다시 자동 확인 → 메인 서버 로그에 attempt 1~3, 클라이언트에 503 문구
docker stop n3-battle
docker start n3-battle
```
