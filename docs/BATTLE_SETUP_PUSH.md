# 맵 데이터 전투 서버 전달 (BattleSetup 밀어 넣기)

> 2026-12-11 · 관련 커밋: N3_Server `35457b8`, GRAFTWAKE `0828a7c`

## 요약

방장이 게임을 시작하면 메인 서버가 다음 정보를 하나(`BattleSetup`)로 묶어 전투 서버로 밀어 넣습니다.

- 확정된 맵 JSON(1-1 v08)
- 시드
- 방 번호
- 참가자 ID

전투 서버가 내용이 온전한지 확인하고 답해야 방이 시작됩니다.

| 구분 | 내용 |
| --- | --- |
| 이번 작업 범위 | 데이터 **전달 경로와 확인**까지<br>- 메인 서버: 보내기, 응답 처리<br>- 전투 서버: 받기, 확인, 보관<br>- 클라이언트: 받은 맵 해시 확인, 컴파일 유지용 최소 수정 |
| 범위 밖 | - 전투 서버: 맵 구성, 웨이브 진행, 동기화, 전투 계산<br>- 클라이언트: 전투 씬<br>전투 담당자가 이 데이터를 받아 작업합니다 |
| 결과 | - 메인 서버 테스트 92개 통과<br>- 전투 서버·클라이언트 C# 컴파일 오류 0개<br>- 로컬 Docker에서 전체 흐름 확인 |

## 전체 흐름

```mermaid
sequenceDiagram
    participant M as 메인 서버
    participant B as 전투 서버
    participant C as 클라이언트 (2명)
    Note over M: 방장 시작: 시드 생성, 맵 선택<br/>맵 바이트의 sha256 계산
    M->>B: ① BattleSetup 밀어 넣기 (POST /battles/setup)<br/>참가자·방 번호·시드·맵 바이트·sha256
    Note over B: 해시·명단·시드·맵 확인<br/>통과하면 BattleRoom 생성
    B-->>M: ② BattleSetupAck (전투 서버가 직접 계산한 sha256)
    Note over M: 해시 일치 → STARTED<br/>실패 → 재시도, 끝내 503·WAITING
    C->>M: /rooms/mine 폴링
    M-->>C: ③ Room STARTED (맵 없음)
    C->>B: ④ 입장권으로 접속 (Mirror)
    B-->>C: ⑤ BattleStart (같은 맵 바이트 + sha256)
    Note over C: 받은 바이트로 sha256 확인<br/>→ BattleClient.LatestMap
```

- 맵은 메인 서버에서 클라이언트까지 같은 바이트로 갑니다. 받는 쪽마다 sha256을 다시 계산해 확인합니다.
- 예비 경로 `/internal/battles/setup`은 유지됩니다. 전투 서버 재시작 뒤 복구는 클라이언트 재접속 시도(약 3회, 1초 간격) 안에 다시 붙을 때만 가능합니다. 그렇지 않으면 플레이어는 로비로 돌아가 새로 시작하며, 메인 서버는 첫 presence 이후 준비 중 10초 / 전투 중 60초 단절 시 방을 정리합니다.

## 결정과 이유

| 결정 | 이유 |
| --- | --- |
| 기획 JSON 구조를 그대로 `MapDefinition`(proto)으로 새로 정의 | - 데이터 규칙상 Protobuf가 기준이고, JSON은 그 proto의 JSON 형태여야 합니다.<br>- 확정 JSON은 예전 테스트 맵(`MapInfo`)과 구조가 완전히 달라 기존 스키마로 읽을 수 없었습니다.<br>- 키 이름을 JSON과 같게 맞춰, 기획 파일을 고치지 않고 그대로 읽습니다. |
| 없는 키나 틀린 형식이 있으면 메인 서버가 시작되지 않음 | - 기획 파일 오타가 전투 중 버그가 되기 전에 배포 단계에서 잡힙니다.<br>- 값이 하나도 빠지지 않는지 테스트로 확인합니다. |
| 미정(null) 항목: 문자열은 `""`, 숫자는 optional, 구조 미정은 `google.protobuf.Value` | 기획이 아직 정하지 않은 값도 파일에 그대로 둘 수 있습니다. 구조가 정해지면 전용 메시지로 바꿉니다. |
| 메인 서버가 전투 서버로 **밀어 넣기** (`POST /battles/setup`) | - 요청대로 바꿨습니다. 예전에는 전투 서버가 첫 입장 때 가져갔습니다.<br>- 이제 전투 서버가 입장 전에 맵을 미리 갖고 준비할 수 있습니다. |
| 맵을 **바이트 + sha256**으로 전달하고, 받는 쪽이 다시 계산해 비교 | - 데이터를 정확히 받았는지 확인하기 위해서입니다.<br>- 메시지를 다시 직렬화하면 언어마다 바이트가 달라질 수 있습니다. 그래서 보낸 바이트 그대로 해시를 확인합니다.<br>- 클라이언트까지 같은 바이트가 갑니다. |
| 전투 서버가 **ack**(자기가 계산한 sha256)로 답하고, 값이 같을 때만 방을 STARTED로 | - 메인 서버도 전투 서버가 제대로 받았는지 압니다.<br>- 받지 못한 방에 클라이언트가 접속하는 일이 없습니다. |
| 응답 코드에 따라 재시도할지, 바로 실패할지를 나눔 | - 일시적인 문제는 재시도합니다: 연결 실패, 5xx, 시간 초과, ack 불일치.<br>- 다시 보내도 결과가 같은 문제는 바로 실패시키고 원인을 로그로 남깁니다: 400 데이터 오류, 401 키 불일치, 409 충돌. |
| 실패하면 방을 WAITING으로 되돌리고 503 | - 방장이 잠시 뒤 다시 시작만 누르면 됩니다.<br>- 반쯤 시작된 방이 남지 않습니다. |
| 시드를 전투 서버에 전달 (`BattleRoom.Random`) | - 요청대로 바꿨습니다.<br>- 압박 스폰 종류 뽑기 같은 무작위 요소를 같은 시드로 재현할 수 있어 버그를 추적하기 쉽습니다.<br>- 결과를 저장할 때 시드와 맵 ID도 남깁니다. |
| 가져오기 경로(`/internal/battles/setup`)는 예비로 유지 | 전투 서버 재시작 후 클라이언트가 약 3회, 1초 간격 재접속 시도 안에 다시 붙고 메인 서버에 방이 남아 있을 때만 복구됩니다. 보장된 재시작 복구가 아닙니다. |

## 응답별 처리

전투 서버(`Server/SetupReceiver.cs`)가 답하는 방식과, 메인 서버(`src/battle/setupPush.ts`)가 그 답을 처리하는 방식입니다.

| 전투 서버 응답 | 언제 | 메인 서버 동작 |
| --- | --- | --- |
| 200 `BattleSetupAck` | 확인을 통과해 방을 준비함. 같은 내용을 다시 받아도 200 | `room_id`와 `map_sha256`이 보낸 값과 같으면 STARTED. 다르면 전달 중 손상으로 보고 재시도 |
| 400 | 본문이 `BattleSetup`이 아니거나 확인에 실패함 | 재시도하지 않음. 503을 돌려주고 방은 WAITING |
| 401 | 내부 키가 없거나 다름 | 재시도하지 않음. 503, 로그에 설정 오류 |
| 409 | 같은 방이 다른 내용으로 이미 진행 중(누가 입장함) | 재시도하지 않음. 503 |
| 413 | 본문이 너무 큼 (맵 512KB 초과) | 재시도하지 않음. 503 |
| 429, 5xx, 연결 실패, 1.5초 안에 응답 없음 | | 0.3초 뒤, 1초 뒤 재시도 (모두 3번, 최악 약 6초). 끝내 실패하면 503 |

- 전투 서버가 확인하는 항목은 `Server/BattleSetupCheck.cs`에 있습니다.
  - `sha256(map_data)`가 `map_sha256`과 같은지
  - `map_data`가 `MapDefinition`으로 읽히고 `map_id`가 있는지
  - `stage`의 맵마다 해시와 `map_id`가 맞는지
  - 명단이 서로 다른 2명인지
  - `seed`가 0이 아닌지
- 같은 방이 다른 내용으로 다시 왔을 때, 아직 아무도 들어오지 않았으면 새 내용으로 바꿉니다. 메인 서버 전달이 실패한 뒤 방장이 다시 시작하면 시드가 새로 만들어지기 때문입니다.

## 전투 담당자가 쓰는 곳

전투 서버의 방 객체(`GRAFTWAKE/Assets/3.Script/Server/BattleRoom.cs`)에 확인을 마친 값이 들어 있습니다. 맵 구성과 진행은 여기서 읽어 만들면 됩니다.

| 값 | 내용 |
| --- | --- |
| `room.Map` | 이번 판의 맵(`MapDefinition`). 이름이 기획 JSON 키와 같습니다. 예: `Map.SpawnPolicy.Waves`, `Map.ObjectivePressure`, `Map.Music`, `Map.DownedPolicy` |
| `room.Setup.Seed` | 이번 판의 시드. 0이 아닙니다 |
| `room.Random` | 시드로 시작한 `System.Random`. 판 안의 무작위 요소에 이것만 쓰면 같은 시드로 재현됩니다 |
| `room.RoomNo` | 로비에 보인 방 번호. 로그와 표시용이고, 방을 구분할 때는 `RoomId`를 씁니다 |
| `room.Setup.PlayerIds` | 참가자 2명. 방장이 첫 번째입니다 |
| `room.Setup.PlayerInfo` | 플레이어 정의(`PlayerDef`). 예: `PlayerInfo.Health.MaxHp`, `PlayerInfo.Weapons`. 전투 서버를 새 C# 생성 코드로 빌드해야 보입니다. 없을 수 있으니 null을 확인합니다 |
| `room.Setup.MonsterInfo` | 몬스터 정의(`MonsterDef`). 예: `MonsterInfo.Common`, `MonsterInfo.Monsters`(`Id`로 구분). 위와 같습니다 |
| `room.Setup.MapData` / `MapSha256` | 받은 원본 바이트와 해시. 클라이언트에 그대로 보냅니다 |

- 방은 `BattleServer.CreateRoom`에서 만들어집니다. 밀어 넣기와 가져오기 모두 여기를 거칩니다.
  - 로그 예: `방 생성(밀어 넣기): <room_id> #<번호>, 시드 …, 맵 stage_01_01 (…바이트, sha256 …)`
- 클라이언트는 `BattleClient.LatestMap`으로 같은 맵을 읽습니다. 해시 확인을 통과한 맵만 들어 있고, 통과하지 못했으면 null입니다.
- 스키마는 `N3_Server/proto/n3/v1/`의 `map.proto`, `player.proto`, `monster.proto`입니다. 기획 JSON이 바뀌면 다음 순서로 맞춥니다.
  1. 해당 `.proto`를 함께 고칩니다.
  2. `npm run proto`를 실행합니다.
  3. `npm run proto:client`를 실행해 C# 코드를 다시 만듭니다.

## 설정·배포 변경

전투 서버에 내부 HTTP 포트 7780이 새로 생겼습니다. 외부에 열지 않고 메인 서버만 부릅니다.

| 설정 | 어디 | 기본값 | 설명 |
| --- | --- | --- | --- |
| `BATTLE_SERVER_URL` | 메인 서버 | Docker: `http://battle:7780` | 밀어 넣을 전투 서버 주소입니다. 비우면 밀어 넣지 않고, 전투 서버가 가져가는 예비 경로만 씁니다. 전투 서버 없이 로비만 시험할 때 씁니다 |
| `BATTLE_SETUP_PORT` | 전투 서버 | `7780` | 전투 정보를 받는 내부 HTTP 포트 |
| `BATTLE_SETUP_HOST` | 전투 서버 | `+` (모든 주소) | Windows에서 직접 실행할 때만 `localhost`로 바꿉니다 |
| `BATTLE_SETUP_BIND` | 클라우드 전투 VM | `127.0.0.1` | 메인 서버가 다른 VM에 있을 때만 전투 VM의 사설 IP로 바꿉니다. 공용 IP는 쓰지 않습니다 |

- 인증은 기존 `INTERNAL_API_KEY`를 양쪽이 같이 씁니다. 헤더는 `x-internal-key`입니다.
- 같은 VM이나 로컬 Docker에서는 설정을 바꿀 필요가 없습니다.
- 메인 서버와 전투 서버를 다른 VM에 두면 두 가지를 바꿉니다.
  - 메인 서버: `BATTLE_SERVER_URL=http://<전투 VM 사설 IP>:7780`
  - 전투 VM: `BATTLE_SETUP_BIND=<전투 VM 사설 IP>`
- 전투 서버가 꺼져 있으면 방 시작이 503(`BATTLE_SERVER_UNAVAILABLE`)이 됩니다.

## 테스트 가이드

로컬 Docker(메인 서버 + MongoDB + 전투 서버)에서 확인합니다. 명령은 모두 `N3_Server` 폴더에서 실행합니다.

### 자동 테스트 (메인 서버)

1. `npm test`를 실행하면 92개가 통과해야 합니다. 테스트 파일은 `test/battlePush.test.ts`와 `test/mapContent.test.ts`입니다. 확인하는 내용은 다음과 같습니다.
   - 맵 JSON 값이 빠지지 않는지
   - 밀어 넣기 응답별 처리(재시도, 바로 실패, 시간 초과)
   - 실패하면 방이 WAITING으로 돌아가는지
   - 시작 요청이 동시에 와도 한 번만 보내는지

### 로컬 Docker로 전체 흐름 확인

1. 전투 서버를 빌드하고 실행합니다. Unity 메뉴 **N3 > 빌드 > 전투 서버 → 로컬 Docker**를 씁니다. 이미 빌드했다면 `docker compose --profile battle up -d --build`를 실행합니다.
2. `docker logs n3-battle`로 전투 서버가 받을 준비가 됐는지 봅니다.
   - 기대 로그: `[SetupReceiver] 전투 정보 받는 곳: http://+:7780/battles/setup`
3. 방을 시작합니다. 클라이언트 두 개로 방을 만들어 시작하거나, `npm run dev:room`을 실행합니다. `dev:room`은 테스트 계정 두 개로 시작된 방을 만듭니다.
4. `docker logs n3-server`로 메인 서버 로그를 봅니다.
   - 기대 로그: `battle setup pushed` (roomId, roomNo, bytes, attempts가 함께 찍힘)
5. 전투 서버 로그를 봅니다. 클라이언트가 들어오면 `전투 시작`이 이어서 찍힙니다.
   - 기대 로그: `방 생성(밀어 넣기): <room_id> #<번호>, 참가자 …, 시드 …, 맵 stage_01_01 (…바이트, sha256 …)`
6. 클라이언트 로그를 봅니다. Unity Console이나 Player.log에서 확인합니다.
   - 기대 로그: `[BattleWorld] 맵 수신(해시 확인): 방 #<번호>, stage_01_01, 일반 웨이브 3개, 음악 레이어 5개, 압박 스폰 30초`

### 실패 처리 확인

| 확인할 것 | 하는 법 | 기대 결과 |
| --- | --- | --- |
| 전투 서버가 꺼진 채 시작 | `docker stop n3-battle` 뒤 방 시작 | 약 6초 안에 503 (시도마다 1.5초 대기)<br>방은 WAITING<br>메인 서버 로그에 `battle setup push failed`가 3번 (응답 없음 또는 연결 실패) |
| 다시 켜고 재시작 | `docker start n3-battle` 뒤 다시 시작 | 200 STARTED<br>전투 서버 로그에 `방 생성(밀어 넣기)` |
| 내부 키 불일치 | 한쪽 `INTERNAL_API_KEY`만 바꾼 뒤 시작 | 재시도 없이 503<br>메인 서버 로그에 `HTTP 401 … (INTERNAL_API_KEY 가 전투 서버와 다름)` |
| 전투 서버 재시작 후 입장 (예비 경로) | 방 시작 → 전투 서버 재시작 → 클라이언트 입장 | 약 3회, 1초 간격 재접속 시도 안에 다시 붙으면 `방 생성(가져오기)`. 실패하면 로비에서 새로 시작하며 첫 presence 이후 준비 중 10초 / 전투 중 60초 단절 시 메인 서버 방 정리 |
| 기획 JSON 오타 | JSON에 없는 키를 넣고 메인 서버 재시작 | 메인 서버가 시작되지 않고, 어느 파일의 어느 키가 틀렸는지 출력 |

## 남은 일·주의점

- **확인한 것:** 로컬 Docker에서 다음 흐름이 모두 동작했습니다.
  - 방 시작 → 밀어 넣기 1번에 성공(10,620바이트) → 전투 서버가 해시를 확인하고 방 생성(`stage_01_01`, 시드, 방 번호) → STARTED
  - 전투 서버를 끄면 약 6초 안에 503이 나오고, 다시 켜면 바로 성공합니다.
- **클라이언트까지 확인 완료 (2026-12-11):** 실제 클라이언트 빌드 2개로 맵 수신·해시 확인, 실패·복구까지 확인했습니다. 503 안내 문구도 추가했습니다. 자세한 결과·로그·예상 문제는 [BATTLE_SETUP_E2E_AND_LOGS.md](BATTLE_SETUP_E2E_AND_LOGS.md).
- **정책 값은 문자열:** 맵 JSON의 정책 값은 지금 문자열입니다(예: `spawn_one_immediately_then_restart_global_interval`). 전투 담당자가 쓰면서 값이 굳으면 enum으로 바꾸는 것을 권합니다.
- **검토 메모도 전달됨:** 기획 JSON의 `guideReview`(검토 메모)도 그대로 전달됩니다. 전투에는 필요 없지만, 파일을 고치지 않고 읽기 위해 스키마에 넣었습니다.
- **맵 순서:** 시드로 고르지 않고 `stage_01_01`부터 순서대로 진행합니다. 스테이지(씬)별 전달은 [BATTLE_STAGE_MAPS.md](BATTLE_STAGE_MAPS.md)를 봅니다. 맵 테마 선택이 생기면 메인 서버가 맵을 정하는 부분만 바뀝니다.
