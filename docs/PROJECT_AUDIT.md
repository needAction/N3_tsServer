# N3 프로젝트 전체 구조·코드 분석 및 테스트 목록

> 기준일: 2026-12-11
> 분석 범위: `N3_Server`와 인접 Unity 프로젝트 `GRAFTWAKE`
> 2026-12-11 코드 대조 검수: 매칭 흐름(밀어 넣기·ack), 재시도 조건, `touch()` 호출 범위, 저장 위치, 전투 서버 로그 구현, 로그 확인 방법, 검증 상태를 실제 코드·실행 결과에 맞게 고침. "제안"으로 표시한 항목은 아직 구현되지 않은 것.

## 1. 전체 구조

```text
N3_project/
├─ N3_Server/   TypeScript + Fastify + MongoDB
│  ├─ 인증/세션
│  ├─ 방·초대 매칭
│  ├─ 시드 기반 맵 선택
│  ├─ 전투 서버 내부 API
│  └─ 전투 결과 저장
└─ GRAFTWAKE/   Unity 6 + C# + Mirror
   ├─ 클라이언트 UI·씬 흐름
   ├─ 메인 서버 HTTP/Protobuf 통신
   ├─ Mirror 전투 서버 접속
   └─ 전투 서버 권한 상태 표시
```

```text
클라이언트 입력 → Mirror 전투 서버 → 전투 계산·동기화 → 클라이언트 스냅샷
메인 서버 → 방/시드/맵/입장권 관리 → 전투 서버 setup
전투 서버 → 메인 서버 result → MongoDB
```

## 2. 책임 경계

| 영역 | 책임 | 평가 |
| --- | --- | --- |
| `src/config` | 환경 변수와 설정 검증 | 인프라 경계 분리 |
| `src/http` | Fastify, 인증, Protobuf, 라우팅 | HTTP 어댑터로 적절 |
| `src/matchmaking` | 방 상태, 초대, 맵, 시작 방 복구 | 도메인과 저장소 연결 일부 혼재 |
| `src/session` | 사용자, 비밀번호, 토큰 | 책임이 비교적 명확 |
| `src/content` | Protobuf JSON 콘텐츠 검증 | 데이터 기반 설계에 부합 |
| `GRAFTWAKE/.../Client/Flow` | 씬 흐름 | 정적 전역 조정자 |
| `GRAFTWAKE/.../Client/Battle` | Mirror 접속·재접속·스냅샷 표시 | 서버 권한 구조 양호 |
| `GRAFTWAKE/.../Server` | 전투 서버 인증·방·결과 | 전투 권위의 중심 |

강점은 전투 계산의 서버 권한 분리, Protobuf 계약 통합, 콘텐츠 검증, 결과 저장 일원화다. 주요 구조 위험은 메모리 기반 매칭 상태의 수평 확장 한계, `SceneFlow`의 `async void`와 전역 상태, 스냅샷의 문자열/복사 기반 처리 비용이다.

## 3. 주요 코드 흐름

### 서버 시작

입장권 키 검증 → 콘텐츠 로딩/검증 → MongoDB 연결 → 시작 방 복구 → 세션 인덱스 → 공개 API와 내부 API 기동.

관련 파일: [`src/index.ts`](../src/index.ts), [`src/http/server.ts`](../src/http/server.ts)

### 매칭

```text
create/join → waiting → ready → host start
→ seed/map 생성 → 전투 서버로 BattleSetup 밀어 넣기 → ack 해시 확인
→ STARTED → started_rooms 저장 (HTTP 라우트)
→ battle-ticket → Mirror 접속 → BattleStart(맵 바이트·해시)
STARTED → (전투 서버) PREPARED/RUNNING 생존 신호 2초 간격 → result/abort 또는 presence 만료로 정리
```

밀어 넣기가 실패하면 방은 WAITING 으로 돌아가고 503 을 돌려준다 (자세한 내용: [`BATTLE_SETUP_PUSH.md`](BATTLE_SETUP_PUSH.md)).

관련 파일: [`src/matchmaking/rooms.ts`](../src/matchmaking/rooms.ts), [`src/http/routes/rooms.ts`](../src/http/routes/rooms.ts), [`src/battle/setupPush.ts`](../src/battle/setupPush.ts)

### 클라이언트

[`SceneFlow.cs`](../../GRAFTWAKE/Assets/3.Script/Client/Flow/SceneFlow.cs)는 전투 씬을 로드한 뒤 `BattleWorld`를 생성하고 `BattleClient.Connect`를 호출한다. 연결 종료 시 로비로 돌아간다.

## 4. 최적화 우선순위

### P0: 전투 스냅샷 GC

대상: [`BattleClient.cs`](../../GRAFTWAKE/Assets/3.Script/Client/Battle/BattleClient.cs), [`BattleWorld.cs`](../../GRAFTWAKE/Assets/3.Script/Client/Battle/BattleWorld.cs)

패킷 파싱, `Clone`, 문자열 ID, dictionary/hash set 순회가 초당 20회 반복된다. Unity Profiler로 GC Alloc부터 측정한 뒤 다음 순서로 개선한다.

1. 연결 시 문자열 `player_id`를 정수 슬롯으로 매핑
2. 렌더링 상태만 담는 재사용 runtime snapshot 도입
3. `HashSet<string>`을 `bool[]` 또는 bitset으로 변경
4. 전체 Protobuf clone을 제거할 수 있는 소유권 계약 정의

### P1: 입력·씬 전환

입력은 20Hz 새 메시지를 생성하므로 서버 틱과 맞추고 정수 양자화를 검토한다. [`SceneFlow.cs`](../../GRAFTWAKE/Assets/3.Script/Client/Flow/SceneFlow.cs)의 `EnterBattle`과 `ToLobby`는 중복 전환 경쟁 가능성이 있으므로 `Login → Lobby → EnteringBattle → Battle → ReturningLobby` 상태 머신과 `Task` 기반 오케스트레이터로 통합한다.

### P1/P2: 서버 메모리 순회와 캐시

~~[`rooms.ts`](../src/matchmaking/rooms.ts)의 `touch()`가 요청마다 `lastSeen`, 방, 초대를 모두 순회한다.~~ → **2026-12-16 반영**: 가장 빠른 만료 시각 하나만 기억하고 그 시각에만 순회하도록 바꿨다(요청·전투 서버 보고는 비교 1번). 자세한 내용은 [`BATTLE_PRESENCE.md`](BATTLE_PRESENCE.md) 3.6. `listRooms()`의 배열 복사/filter/sort와 [`map.ts`](../src/matchmaking/map.ts)의 콘텐츠 전체 검색은 캐시된 정렬 목록과 `MapCatalog`로 줄인다.

## 5. 테스트 목록

### 기존 서버 테스트

| 영역 | 파일 | 내용 |
| --- | --- | --- |
| 인증 | [`test/auth.test.ts`](../test/auth.test.ts) | 가입, 로그인, 토큰, rate limit |
| 방 | [`test/rooms.test.ts`](../test/rooms.test.ts) | 생성, 입장, 준비, 시작, 퇴장, 초대 |
| 결과 | [`test/battleResults.test.ts`](../test/battleResults.test.ts) | 저장, 중복 보고, 충돌 결과 |
| 전투 setup 전달 | [`test/battlePush.test.ts`](../test/battlePush.test.ts) | ack 검증, 재시도, 503 복귀, 동시 start |
| 복구 | [`test/startedRooms.test.ts`](../test/startedRooms.test.ts) | 저장, 복구, TTL |
| 콘텐츠/맵 | [`test/content.test.ts`](../test/content.test.ts), [`test/mapContent.test.ts`](../test/mapContent.test.ts) | 데이터와 setup |
| 문서 | [`test/openapi.test.ts`](../test/openapi.test.ts) | OpenAPI 계약 |
| 로그 | [`test/logFiles.test.ts`](../test/logFiles.test.ts) | KST, 날짜별 파일, 보관 만료 삭제 |

### 추가 테스트

- 동시 join/start에서 정원 초과와 중복 맵 생성을 막는지
- 서버 재시작 직후 setup/result 순서
- TTL 만료와 결과 보고 동시성
- MongoDB 장애 중 결과 재시도와 idempotency
- 내부 API 키 brute force와 내부 포트 노출
- Protobuf 크기·목록·중첩 입력 한계
- `SceneFlow` 중복 진입, 연결 실패, 종료 이벤트 경쟁
- 재접속 후 BattleStart/hydrate 순서
- 오래된 tick, 중복 tick, tick wrap-around
- 잘못된 ID, NaN/Infinity 좌표, 이벤트 구독 해제
- client/server 씬 목록과 실제 파일 일치

### 성능 테스트

2/10/50/100 플레이어 스냅샷, 초당 20Hz GC Alloc, 입력 패킷량, 방 1천/1만 개 `/rooms` latency, 동시 로그인 scrypt CPU, MongoDB 저장 지연, 재접속 중 이벤트 핸들러 누수를 측정한다.

## 6. 서버별 로그 분석 방법

### 6.1 공통 로그 상관관계

**제안 (아직 구현되지 않음)**: 모든 서버 로그에 다음 필드를 포함하도록 표준화한다. 현재 있는 것은 메인 서버의 `reqId`·`roomId`·`roomNo`·`players`·`mapSha256`·`attempt`·`reason`, 전투 서버의 방 ID·방 번호가 들어간 문장형 로그다. `battle_id`는 아직 없다 (지금은 `room_id`가 전투 세션 키를 겸함).

```text
timestamp, service, environment, level, event, room_id,
player_id, battle_id, request_id, tick, duration_ms, error_code
```

- `request_id`: HTTP 요청 하나의 추적 ID
- `room_id`: 메인 서버·전투 서버·클라이언트 로그 연결 키
- `battle_id`: 전투 서버 세션 키 (도입 시)
- `tick`: 전투 상태 순서 분석 키
- 비밀번호, 액세스 토큰, 내부 API 키, 전체 Protobuf 본문은 절대 기록하지 않는다.

분석은 항상 `room_id`로 다음 순서를 재구성한다.

```text
create/join → ready → start → setup → ticket → connect
→ BattleStart → snapshot ticks → BattleEnd → result → cleanup
```

### 6.2 N3 메인 서버 로그

대상: Fastify 공개 API와 내부 API, [`src/http/server.ts`](../src/http/server.ts), [`src/index.ts`](../src/index.ts)

확인할 로그:

- HTTP method/path/status/duration
- `401/403/409/429/5xx` 비율
- `/rooms/mine`와 `/invites/list` 폴링량
- `/internal/battles/setup`, `/internal/battles/result` 지연
- 방 시작 성공률과 start-to-setup 지연
- 결과 저장 실패와 재시도 횟수
- MongoDB 연결/쿼리 지연과 timeout

분석 절차:

1. `5xx`를 `request_id`로 묶는다.
2. 해당 요청의 `room_id`를 찾아 start/setup/result 전체 흐름을 재구성한다.
3. `duration_ms`를 p50/p95/p99로 집계한다.
4. 409는 실제 장애와 정상 경쟁 조건을 분리한다.
5. 429는 IP/계정별 분포를 확인해 공격과 정상 재시도를 구분한다.

### 6.3 전투 서버 로그

대상: `GRAFTWAKE/Assets/3.Script/Server`의 `BattleServer`, `BattleRoom`, `MainServerApi`, `ServerBattleAuthenticator`

**제안 이벤트 이름 (아직 구현되지 않음)**: 지금 전투 서버 로그는 `[BattleServer] 방 생성(밀어 넣기)`, `[SetupReceiver] 응답 200 (확인 완료)`, `전투 시작`, `연결 끊김`, `이탈 처리`, `전투 종료` 같은 한국어 문장형이다. 집계를 위해 아래 이름을 붙이는 것을 제안한다.

```text
server_started
setup_requested
player_authenticated
player_joined
battle_started
input_received_summary
snapshot_sent_summary
player_disconnected
reconnect_started
battle_ended
result_reported
room_destroyed
```

분석 기준:

- `setup` 성공 여부와 참가자 수
- 인증 실패 원인별 비율
- 접속부터 BattleStart까지 시간
- tick 처리 지연과 tick 누락
- snapshot 송신량, 평균/최대 payload 크기
- 입력 수신량과 서버 처리 tick의 불일치
- 재접속 횟수·성공률·최종 disconnect 사유
- result 보고와 메인 서버 응답 코드

전투 상태 전체나 플레이어 개인정보를 매 tick 로그로 남기지 말고, 1초 단위 요약과 오류 tick만 기록한다.

### 6.4 Unity 클라이언트 로그

대상: [`SceneFlow.cs`](../../GRAFTWAKE/Assets/3.Script/Client/Flow/SceneFlow.cs), [`BattleClient.cs`](../../GRAFTWAKE/Assets/3.Script/Client/Battle/BattleClient.cs), [`BattleWorld.cs`](../../GRAFTWAKE/Assets/3.Script/Client/Battle/BattleWorld.cs)

개발 빌드에서만 다음을 기록한다.

- 씬 전환 시작/완료/실패
- `room_id`, profile 이름, 전투 서버 주소(비밀값 제외)
- 입장권 발급 성공/실패
- Mirror connect/auth/join 결과
- reconnect 시도 횟수와 최종 종료 사유
- 수신 tick, 폐기 tick 수, snapshot validation 실패 수
- BattleWorld 활성화/비활성화와 이벤트 구독 상태

운영 빌드에서는 tick마다 `Debug.Log`하지 않고 카운터를 1초 또는 전투 종료 시 요약한다. 로그에는 토큰과 전체 패킷을 넣지 않는다.

### 6.5 MongoDB 로그와 데이터 분석

확인 대상은 `users`, `sessions`, `started_rooms`, `battle_results`다.

- `started_rooms` 증가 후 감소하지 않으면 result 보고 또는 cleanup 문제
- TTL 만료 문서가 계속 남으면 TTL 인덱스와 MongoDB 상태 확인
- `battle_results`의 room별 중복/충돌 결과 확인
- `started_rooms`와 `battle_results`의 room_id 집합 차이 확인
- slow query 로그와 연결 pool 고갈 확인

민감한 사용자 정보는 집계 결과만 기록하고 원문 ID·비밀번호 해시·토큰은 로그 분석 자료로 복사하지 않는다.

### 6.6 Docker/CI 로그

```powershell
docker compose logs server mongo
docker compose logs battle
```

- 로그 본문에 이미 KST 시각이 들어 있다. `--timestamps`를 붙이면 Docker가 UTC 시각을 한 번 더 앞에 붙이므로, 컨테이너 재시작 시점을 맞춰 볼 때만 쓴다.
- `docker logs`는 컨테이너를 교체하면 사라지고 크기 제한(10MB × 3)이 있다. 날짜별 로그 파일도 함께 본다.
  - 로컬: `N3_Server/logs/main/main-YYYY-MM-DD.log`, `N3_Server/logs/battle/battle-YYYY-MM-DD.log`
  - 클라우드: 컨테이너 안 `/app/logs` (볼륨 `main-logs`, `battle-logs`), 예) `docker exec n3-battle tail -n 100 /app/logs/battle-2026-12-11.log`
  - 3일 지난 파일은 서버가 지운다 (`LOG_RETENTION_DAYS`).

분석 순서:

1. 컨테이너 재시작 횟수와 종료 코드
2. health check 실패 시점
3. server/mongo/battle의 동일 시간대 오류 비교
4. 이미지 버전·환경 변수 이름·Protobuf 생성 버전 확인
5. 배포 전후 p95 latency와 5xx 비율 비교

CI에서는 `proto` 생성, 콘텐츠 검사, 서버 build, 서버 test, Unity client build, dedicated server build를 각각 별도 단계로 남기고 실패 단계의 로그를 보존한다.

## 7. 현재 검증 결과

Claude 작업 완료 후 반영된 현재 기준은 다음과 같다.

- 메인 서버가 전투 서버로 `BattleSetup`을 push하고 ack를 검증한다.
- 연결 실패·timeout(1.5초)·429·5xx·ack 해시 불일치는 재시도하고(최대 3번, 0.3초/1초 간격), 그 밖의 4xx(400·401·404·405·409·413 등)는 즉시 실패한다.
- 전달 실패 시 방을 `WAITING`으로 되돌리고 503을 반환한다.
- 메인 서버(`src/log/time.ts`)와 전투 서버(`KstLogHandler.cs`) 로그에 KST 시각을 기록한다.
- 두 서버 모두 `LOG_DIR` 기반 날짜별 로그 파일과 `LOG_RETENTION_DAYS`(기본 3일) 기반 보관 정리가 추가되었다.
- 전투 서버는 받은 BattleSetup 에 대해 `응답 200 (확인 완료)` 또는 `응답 4xx (거절)` 와 이유를 남긴다.
- 전투 setup 전달 시 `roomId`, `roomNo`, 참가자, 바이트 수, 해시 앞부분, 시도 횟수가 로그에 남는다.
- 로그 파일 및 전투 setup 전달 테스트가 추가되었고, 작업 문서에는 메인/전투/클라이언트 smoke 흐름이 정리되어 있다.

세부 작업 문서: [`BATTLE_SETUP_E2E_AND_LOGS.md`](BATTLE_SETUP_E2E_AND_LOGS.md), [`BATTLE_SETUP_PUSH.md`](BATTLE_SETUP_PUSH.md)

### 검증 상태

- 작업 문서 기준 메인 서버 자동 테스트 95개 통과
- 로그 테스트에 KST 변환, 3일 보관 경계, 날짜별 기록 검증이 포함됨
- 로컬 Docker와 실제 클라이언트 2개를 이용한 setup 전달·맵 해시 확인·실패/복구 시나리오가 완료됨
- 2026-12-11 재확인: `npm run build` 성공, `npm test` 95개 전부 통과. Unity 전투 서버·클라이언트(local) batch 빌드도 성공했다.
- 이전 분석 환경에서 build/test 가 실행되지 않았던 것은 그 환경의 권한 제한(`dist`/`Temp/obj` 쓰기, Node `uv_os_get_passwd ENOMEM`) 때문이었고, 코드 문제는 아니었다.

## 8. 로그 구현의 성능·운영 분석

### 현재 구현

| 기능 | 구현 | 평가 |
| --- | --- | --- |
| KST 시각 | [`src/log/time.ts`](../src/log/time.ts) | 컨테이너 timezone에 의존하지 않음 |
| 날짜별 파일 | [`src/log/files.ts`](../src/log/files.ts) | `docker logs` 외 보존 경로 확보 |
| 보관 정리 | 시작 시·1시간마다 실행 | 디스크 무한 증가 방지 |
| Fastify 연결 | `loggerStream`과 `kstTimestamp` | pino와 console의 시간 기준 통일 |
| 전투 setup 로그 | [`src/battle/setupPush.ts`](../src/battle/setupPush.ts) | 실패 원인·재시도 분석 가능 |
| 전투 서버 KST·파일·보관 | [`KstLogHandler.cs`](../../GRAFTWAKE/Assets/3.Script/Server/KstLogHandler.cs) | Unity 로그 처리기를 감싸 모든 `Debug.Log` 에 적용, 파일 쓰기는 lock 으로 직렬화 (HttpListener 스레드에서도 로그를 씀) |
| 전투 setup 응답 로그 | [`SetupReceiver.cs`](../../GRAFTWAKE/Assets/3.Script/Server/SetupReceiver.cs) | 응답 코드와 거절 이유가 메인 서버 로그와 짝을 이룸 |

### 최적화 및 안정성 주의점

1. 메인 서버의 `appendFileSync`는 로그마다 동기 디스크 I/O를 수행할 수 있어 트래픽 증가 시 이벤트 루프 지연과 p95 latency를 측정해야 한다.
2. 로그량이 증가하면 비동기 write stream 또는 bounded queue 기반 배치 기록으로 바꾸고, 큐 상한·drop·flush 정책을 정의한다.
3. 하루 한 파일 정책은 대량 트래픽에서 파일 크기 기준 분할이 필요할 수 있다.
4. 로그 파일 쓰기 실패 시 표준 출력으로 계속 운용하므로 디스크 장애 알림을 별도 모니터링해야 한다.
5. `stampConsole()`과 Fastify logger는 중복 기록하지 않는다 (확인함). Fastify(pino) 로그는 `loggerStream`으로, `console.*` 로그는 `stampConsole`로 각각 한 번씩 표준 출력과 파일에 쓴다.
6. `roomId`와 해시 앞부분은 유지하되, 플레이어 인증 토큰·비밀번호·전체 Protobuf payload는 기록하지 않는다.

### 로그 분석 기준선

```text
메인: start request → push attempt 1..3 → ack/hash 확인
     → STARTED 또는 WAITING/503
전투: setup 수신 → key/map/player 검증 → room 생성
     → client 인증 → BattleStart/snapshot/BattleEnd
```

장애 분석 시 `roomId`를 공통 키로 사용하고 다음을 집계한다.

- setup 성공률, 실패 코드별 비율
- push attempt 평균/최대 횟수
- setup 요청부터 STARTED까지 지연
- 전투 서버 연결 실패·재접속률
- 로그 파일 쓰기 실패 횟수와 파일 크기
- HTTP p50/p95/p99 및 `5xx`, `503`, `429` 비율

## 9. 권장 실행 순서

```text
1. 로그 필드와 request_id/room_id/battle_id 표준화
2. Unity Profiler로 스냅샷 GC 기준선 측정
3. SceneFlow 전환 경쟁 테스트 추가
4. 스냅샷 runtime representation 설계
5. 서버 MapCatalog·만료 정리 분리
6. 서버 부하 테스트와 로그 p95 대시보드 작성
7. 권한이 정상인 CI/Unity Editor에서 build·test 재검증
```

## 10. 객체지향 관점의 전체 평가

### 현재 잘 된 점

- `BattleSetupPusher`, `StartedRoomStore`, `PushLogger`처럼 일부 외부 의존성을 인터페이스로 분리했다.
- `BattlePushError`가 재시도 가능 여부를 결과 객체에 담아 HTTP 세부 구현과 방 시작 흐름 사이의 계약을 만든다.
- 전투 서버가 계산 권한을 갖고 클라이언트는 입력 의도와 표시만 담당해 권한 경계가 분명하다.
- Protobuf 메시지가 서버 간 데이터 계약이고, 맵 바이트와 해시를 검증해 데이터 무결성을 보장한다.
- 테스트용 fetch와 pusher를 주입할 수 있어 setup 전달 실패 시나리오를 격리해서 검증할 수 있다.

### 개선이 필요한 점

#### 1. `Room`이 외부 함수에 의해 직접 변경되는 가변 데이터 객체

[`src/matchmaking/rooms.ts`](../src/matchmaking/rooms.ts)의 `Room`은 `state`, `ready`, `playerIds`, `seed`, `map`이 외부 함수에서 직접 바뀐다. 방 시작·퇴장·실패 복귀 규칙이 여러 함수에 흩어지면 잘못된 상태 전이가 생기기 쉽다.

권장:

```text
Room aggregate
  ├─ join(player)
  ├─ setReady(player, value)
  ├─ beginStarting(startData)
  ├─ markStarted(ack)
  ├─ rollbackStart(reason)
  └─ leave(player)
```

상태 변경은 aggregate 내부에서만 허용하고, 외부에는 `RoomView` 또는 Protobuf 변환용 읽기 모델만 제공한다.

#### 2. 방 시작 Use Case가 도메인·인프라·재시도를 동시에 조정

현재 방 시작 함수(`start()`)는 시드 생성, 맵 생성, 전투 서버 push, 실패 시 rollback 을 묶고, 저장소 저장(`persistStartedRoom`)은 HTTP 라우트([`routes/rooms.ts`](../src/http/routes/rooms.ts))가 따로 호출한다. 시작 규칙이 도메인 모듈과 HTTP 라우트 두 곳에 나뉘어 있는 셈이다. 이 자체는 동작하지만 향후 전투 서버가 여러 개이거나 큐 기반 전달로 바뀌면 변경 범위가 커진다.

권장 경계:

```text
StartRoomCommandHandler
  → Room aggregate
  → MapSelectionPolicy
  → BattleSetupPort
  → StartedRoomRepository
  → RoomStarted / RoomStartFailed event
```

`rooms.ts`는 도메인 규칙과 application service로 나누고, HTTP·MongoDB·fetch는 adapter로 둔다.

#### 3. 모듈 전역 setter가 Service Locator처럼 동작

`setBattleSetupPusher`, `setStartedRoomStore`, `BattleServer.Instance`, `SceneFlow`와 `BattleClient`의 static 상태는 편리하지만 런타임 전역 결합과 테스트 간 상태 누수를 만든다.

개선 방향:

- 서버 시작 시 `RoomService` 생성자에 저장소·pusher·clock·random source를 주입
- Unity는 `BattleBootstrapper`가 lifetime을 조립하고 `BattleClient`는 세션 인스턴스로 관리
- static은 진입점·순수 상수·Unity subsystem reset 정도로 제한

#### 4. `setupPush.ts`에 책임이 많음

현재 한 모듈이 Protobuf 직렬화, HTTP 호출, timeout, retry, 상태 코드 분류, ack 검증, 로그 문맥 생성을 모두 담당한다.

분리 후보:

- `BattleSetupSerializer`
- `BattleServerClient`
- `RetryPolicy`
- `BattleSetupAckValidator`
- `BattleSetupPushTelemetry`

이렇게 하면 재시도 정책만 바꾸거나 HTTP를 메시지 큐로 교체할 때 도메인 코드가 영향을 덜 받는다.

#### 5. 전투 서버 `BattleServer`가 God Object로 커질 위험

Unity `BattleServer`는 setup 수신 연결, 방 저장, 인증 연결, 재접속, 입력 rate limit, snapshot tick, 결과 보고, Unity main thread dispatch를 모두 알고 있다.

현재 프로토타입 단계에서는 허용되지만 다음 경계를 먼저 만든다.

```text
BattleServerBehaviour       Unity lifecycle/transport adapter
BattleRoomService           방 상태와 플레이어 연결
BattleSimulation            틱 기반 전투 규칙
InputCommandProcessor       입력 검증·명령 적용
SnapshotPublisher           스냅샷 생성·전송
BattleResultReporter        결과 보고·재시도
SetupReceiver               내부 HTTP adapter
```

`MonoBehaviour`는 `Awake/Update/OnDestroy`와 엔진 연결만 담당하고, 전투 규칙은 일반 C# 객체로 분리한다.

## 11. 적용하기 좋은 디자인 패턴과 기법

| 패턴/기법 | 적용 위치 | 도입 목적 | 주의점 |
| --- | --- | --- | --- |
| Aggregate + State | `Room`, `BattleRoom` | 상태 전이와 불변식 캡슐화 | 단순 DTO에 과도하게 적용하지 않음 |
| Command | `StartRoom`, `JoinBattle`, `PlayerInput` | 입력 의도와 결과 이벤트 분리 | 명령 객체에 실행 결과를 섞지 않음 |
| Domain Event / Observer | `RoomStarted`, `BattleEnded`, `SnapshotReceived` | 독립 소비자 연결 | 전역 이벤트 버스로 모든 호출을 우회하지 않음 |
| Strategy | 맵 선택, retry/backoff, reconnect 정책 | 정책 교체와 테스트 | 정책과 상태 소유권을 분리 |
| Factory | `BattleRoom`, `NetworkManager`, 플레이어 표시 객체 | 검증된 생성과 초기화 순서 보장 | `new`를 숨기기 위한 Factory는 만들지 않음 |
| Repository | `StartedRoomStore`, battle result 저장 | MongoDB와 도메인 분리 | 저장소 모델을 도메인 객체로 그대로 노출하지 않음 |
| Facade / Application Service | 방 시작 전체 흐름, 클라이언트 API | 여러 서비스를 하나의 유스케이스로 조정 | Facade에 규칙을 몰아넣지 않음 |
| Adapter / Ports | Fastify, HttpListener, Mirror, Protobuf | 외부 기술과 도메인 격리 | port 인터페이스를 도메인 용어로 설계 |
| Specification | 방 시작 조건, 참가자/맵 검증 | 조건 조합과 오류 설명 재사용 | 단순 조건까지 클래스로 만들지 않음 |
| Inbox/Outbox | setup push, result report | 중복·재시작·응답 유실 대응 | MongoDB 원자성 및 재처리 키 필요 |
| Retry + Circuit Breaker | setup push, result report | 일시 장애 흡수와 연쇄 장애 차단 | 400/401/409처럼 재시도하면 안 되는 오류는 제외 |
| Object Pool | 플레이어·몬스터·투사체 표시 | Instantiate/Destroy와 GC 감소 | 풀 반환 시 상태 reset 계약 필수 |
| Snapshot + Interpolation | `BattleSnapshot`, `BattleWorld` | 서버 권한 상태 표시와 네트워크 지터 완화 | 보간은 판정 로직이 아님 |
| Fixed Tick / Clock injection | 전투 서버 simulation | 재현 가능한 틱·테스트 | `Time.time`과 난수를 도메인 규칙에 직접 사용하지 않음 |

### 우선 적용할 패턴

1. `Room` Aggregate + `StartRoomCommandHandler`
2. `BattleSetupPort` + `RetryPolicy` + `CircuitBreaker`
3. `BattleSimulation`과 `BattleServerBehaviour` 분리
4. `BattleSnapshot`의 슬롯 기반 runtime representation
5. setup/result 재처리를 위한 Inbox/Outbox 또는 idempotency 저장

### 네트워크·P2P·리플레이 확장 시 지켜야 할 원칙

- 클라이언트는 `PlayerInputCommand`만 보내고 최종 상태는 권위 서버가 결정한다.
- 방 ID·플레이어 ID·맵 ID·tick·명령 순서를 직렬화 가능한 값으로 유지한다.
- 전투 서버의 랜덤 소스와 시드 사용 위치를 명시하고, 프레젠테이션 랜덤과 gameplay 랜덤을 분리한다.
- 재접속은 현재 snapshot과 마지막 처리 tick을 기준으로 복구한다.
- 여러 전투 서버로 확장할 때 메인 서버가 방 권위자인지 전투 서버가 lease를 갖는지 결정하고, 단순히 메모리 Map을 공유한다고 가정하지 않는다.
- 결과 보고는 중복 수신을 전제로 idempotent하게 만들고, 동일 room의 다른 결과는 충돌로 보존한다.

## 12. 객체지향 개선 로드맵

```text
1단계: 현재 기능 유지
  Room state 전이 표 작성, setup/result 로그 상관관계 표준화

2단계: 책임 분리
  Room aggregate, StartRoomCommandHandler, BattleSetupPort 도입

3단계: 전투 도메인 분리
  BattleSimulation, InputCommandProcessor, SnapshotPublisher 분리

4단계: 내결함성
  idempotency key, Inbox/Outbox, Circuit Breaker, 결과 재처리

5단계: 성능
  snapshot 슬롯화, Object Pool, 비동기 로그 writer, 부하 측정
```

패턴 도입의 완료 기준은 클래스 수가 아니라 상태 불변식 테스트, 외부 어댑터 교체 가능성, 재시작/중복/순서 뒤섞임에 대한 복구 가능성, 측정된 GC와 latency 개선이다.
