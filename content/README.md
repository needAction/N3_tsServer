# 기획 콘텐츠 (JSON)

메인 서버가 **시작할 때 한 번 읽는** 기획 데이터입니다. 매칭이 성공하면 메인 서버가 이 원본을 가공해 이번 판의 맵(`MapInfo`)을 만들고, 내부 API(`/internal/battles/setup`)로 전투 서버에 전달합니다.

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

## 반영

- 서버 실행 중에는 다시 읽지 않습니다. 고친 뒤 메인 서버를 다시 시작(배포)하면 반영됩니다.
- 이미 시작된 방은 시작할 때 만든 맵을 그대로 씁니다 (`started_rooms`에 저장됨).
- 콘텐츠만 바꿨다면 Unity 빌드(클라이언트, 전투 서버)는 다시 할 필요가 없습니다. 씬·프리팹·앵커 같은 Unity 리소스가 바뀌면 Unity 빌드도 필요합니다.

## 현재 상태

| 폴더 | 내용 |
| --- | --- |
| `n3.v1.MapDefinition/` | 맵(스테이지) 데이터. 구조는 `proto/n3/v1/map.proto`. 방이 시작되면 시드로 하나를 골라 내부 API로 전투 서버에 보냄 |

- `GRAFTWAKE_Map_Test.json`은 내부 API 전달 확인용 **테스트 데이터**입니다. 기획 확정 데이터가 오면 교체합니다.
- 전달 확인 테스트: `test/mapContent.test.ts` (방 시작 → `/internal/battles/setup` 응답의 맵이 원본과 같은지)
