import type { Value } from '@bufbuild/protobuf/wkt';
import type { MapDefinition, MapInfo } from '../generated/n3/v1/map_pb.js';
import { comparePosition, mapIdOf, parseMapId, type MapPosition } from './stages.js';

// 맵 콘텐츠(n3.v1.MapDefinition) 내용 검사. 서버 시작·npm run content:check 때 형식 검사(fromJson) 다음에 돈다.
// - 오류(problems): 지금 값으로 전투가 틀어지는 것. 서버가 시작되지 않는다
// - 경고(warnings): 아직 정해지지 않은 배치 값(씬·시작 위치·영역·앵커). 시작은 막지 않고 목록만 보여 준다
//   값이 채워지면 경고가 사라진다. 위치·영역은 proto 타입이 정해지면 형식 검사를 여기에 더한다
//   (docs/BATTLE_STRUCTURE_REVIEW.md 3.1)

/** 전투 서버 방 인원 (GRAFTWAKE BattleRoom.Capacity 와 같아야 함) */
export const BATTLE_ROOM_CAPACITY = 2;

export interface MapCheckEntry {
  file: string; // 오류 메시지용 경로
  message: MapDefinition;
}

export interface CheckResult {
  problems: string[];
  warnings: string[];
}

/** monsterIds: MonsterDef 에 있는 몬스터 id. 정의 파일이 없으면 undefined (종류 확인을 건너뜀) */
export function checkMaps(entries: readonly MapCheckEntry[], monsterIds?: ReadonlySet<string>): CheckResult {
  const problems: string[] = [];
  const warnings: string[] = [];

  const filesById = new Map<string, string[]>();
  const positions: MapPosition[] = [];
  for (const { file, message } of entries) {
    const error = (text: string) => problems.push(`${file}: ${text}`);
    const warn = (text: string) => warnings.push(`${file}: ${text}`);

    // ── 맵 ID ──
    const mapId = mapIdOf(message);
    if (!mapId) error('mapId 가 비어 있습니다 (전투 서버가 이 맵을 거절합니다)');
    else {
      const seen = filesById.get(mapId) ?? [];
      filesById.set(mapId, [...seen, file]);
      const position = parseMapId(mapId);
      if (!position) error(`mapId ${mapId} 가 규칙과 다릅니다 (stage_01_01 형식 또는 stage_boss)`);
      else if (seen.length === 0) positions.push(position);
      const name = file.slice(file.lastIndexOf('/') + 1).replace(/\.json$/, '');
      if (name !== mapId) error(`파일 이름이 mapId(${mapId}) 와 다릅니다`);
    }

    // 간단 형식({ "map": ... })은 상세 형식의 배치·정책 항목이 없어 웨이브만 본다
    if (message.map) {
      if (message.mapId && message.mapId !== message.map.mapId) error(`mapId(${message.mapId}) 와 map.mapId(${message.map.mapId}) 가 다릅니다`);
      checkMapInfo(message.map, monsterIds, error);
      continue;
    }
    const meta = message.guideReview?.mapMetadata;
    const metaId = meta?.mapId?.value.trim();
    if (mapId && metaId && metaId !== mapId) error(`guideReview.mapMetadata.mapId(${metaId}) 가 mapId(${mapId}) 와 다릅니다`);

    // ── 인원 ──
    const count = meta?.playerCount;
    if (count && (count.min > 0 || count.max > 0)) {
      if (count.max < count.min) error(`playerCount 가 min ${count.min} > max ${count.max} 입니다`);
      else if (count.min > BATTLE_ROOM_CAPACITY || count.max < BATTLE_ROOM_CAPACITY)
        error(`playerCount(${count.min}~${count.max}) 에 전투 방 인원 ${BATTLE_ROOM_CAPACITY}명이 포함되지 않습니다`);
    }

    // 시작 인원: 방 시작 구역에 들어와야 웨이브가 시작되는 생존자 수.
    // 기획 v08은 1 (먼저 들어온 생존자 1명으로 시작, 씬 전환만 2명). 방 인원을 넘을 수는 없다
    const required = message.startPolicy?.requiredPlayers ?? 0;
    if (message.startPolicy && (required < 1 || required > BATTLE_ROOM_CAPACITY))
      error(`startPolicy.requiredPlayers 가 ${required} 입니다 (1~${BATTLE_ROOM_CAPACITY}명이어야 함)`);

    // ── 웨이브 ──
    const waves = message.spawnPolicy?.waves ?? [];
    waves.forEach((wave, i) => {
      if (wave.waveNumber !== i + 1) error(`spawnPolicy.waves[${i}].waveNumber 가 ${wave.waveNumber} 입니다 (1부터 차례로 ${i + 1} 이어야 함)`);
      if (wave.totalCount === 0) error(`spawnPolicy.waves[${i}].totalCount 가 0 입니다`);
    });
    const totals = waves.map((w) => w.totalCount);
    const expected = message.validation?.normalWaveTotals ?? [];
    if (expected.length > 0 && expected.join() !== totals.join())
      error(`validation.normalWaveTotals [${expected}] 가 웨이브 totalCount [${totals}] 와 다릅니다`);
    const planned = message.validation?.normalPlannedSpawnCount ?? 0;
    const sum = totals.reduce((a, b) => a + b, 0);
    if (planned > 0 && planned !== sum) error(`validation.normalPlannedSpawnCount ${planned} 가 웨이브 합계 ${sum} 와 다릅니다`);

    // ── 좌표 단위 ──
    const unit = meta?.worldUnitToMeters;
    if (unit === undefined) warn('좌표 단위(guideReview.mapMetadata.worldUnitToMeters) 가 아직 없습니다');
    else if (!(unit > 0)) error(`worldUnitToMeters 가 ${unit} 입니다 (0보다 커야 함)`);

    // ── 씬 ──
    if (!meta?.sceneFile?.value.trim()) warn('씬(guideReview.mapMetadata.sceneFile) 이 아직 없습니다');

    // ── 시작 위치 ──
    const starts = meta?.playerStartLocations ?? [];
    duplicates(starts.map((s) => s.role.trim())).forEach((role) =>
      error(role ? `playerStartLocations 에 역할 ${role} 이 두 번 있습니다` : 'playerStartLocations 에 역할(role) 이 빈 항목이 있습니다'),
    );
    duplicates(starts.map((s) => s.anchorId.trim()).filter(Boolean)).forEach((id) => error(`playerStartLocations 에 앵커 ${id} 가 두 번 있습니다`));
    if (starts.length === 0) warn('시작 위치(playerStartLocations) 가 아직 없습니다');
    for (const s of starts) {
      if (!s.anchorId.trim()) warn(`시작 위치 ${s.role || '?'} 의 anchorId 가 아직 없습니다`);
      if (isEmpty(s.position)) warn(`시작 위치 ${s.role || '?'} 의 position 이 아직 없습니다 (proto 타입 미정)`);
    }

    // ── 영역 ──
    if (isEmpty(meta?.walkableArea?.value)) warn('이동 가능 영역(walkableArea) 이 아직 없습니다 (proto 타입 미정)');
    if (isEmpty(meta?.blockedAndCollisionAreas?.value)) warn('충돌 영역(blockedAndCollisionAreas) 이 아직 없습니다 (proto 타입 미정)');

    // ── 스폰 앵커 ──
    if (isEmpty(message.spawnPolicy?.anchorSelection?.worldPositions)) warn('웨이브 스폰 좌표(spawnPolicy.anchorSelection.worldPositions) 가 아직 없습니다 (proto 타입 미정)');
    const pressure = message.objectivePressure;
    if (pressure?.enabled) {
      const anchors = pressure.spawnAnchorIds.map((id) => id.trim());
      if (anchors.some((id) => !id)) error('objectivePressure.spawnAnchorIds 에 빈 값이 있습니다');
      duplicates(anchors.filter(Boolean)).forEach((id) => error(`objectivePressure.spawnAnchorIds 에 ${id} 가 두 번 있습니다`));
      if (pressure.spawnPointCount > 0 && anchors.length !== pressure.spawnPointCount)
        error(`objectivePressure.spawnPointCount ${pressure.spawnPointCount} 와 spawnAnchorIds ${anchors.length}개가 다릅니다`);
      if (/placeholder/i.test(pressure.anchorIdsStatus)) warn(`압박 스폰 앵커가 임시 이름입니다 (${pressure.anchorIdsStatus})`);
    }
  }

  for (const [id, files] of filesById) {
    if (files.length > 1) problems.push(`mapId ${id} 가 여러 파일에 있습니다: ${files.join(', ')}`);
  }
  problems.push(...checkOrder(positions));
  return { problems, warnings };
}

function checkMapInfo(map: MapInfo, monsterIds: ReadonlySet<string> | undefined, error: (text: string) => void): void {
  if (map.waves.length === 0) error('map.waves 가 비어 있습니다');
  if (map.waveCount !== map.waves.length) error(`map.waveCount ${map.waveCount} 와 waves ${map.waves.length}개가 다릅니다`);
  map.waves.forEach((wave, i) => {
    const at = `map.waves[${i}]`;
    if (wave.waveNumber !== i + 1) error(`${at}.waveNumber 가 ${wave.waveNumber} 입니다 (1부터 차례로 ${i + 1} 이어야 함)`);
    if (wave.monsters.length === 0) error(`${at}.monsters 가 비어 있습니다`);
    wave.monsters.forEach((spawn, j) => {
      if (spawn.spawnCount === 0) error(`${at}.monsters[${j}].spawnCount 가 0 입니다`);
      if (!spawn.anchorName.trim()) error(`${at}.monsters[${j}].anchorName 이 비어 있습니다`);
      if (!spawn.monsterType.trim() || (monsterIds && !monsterIds.has(spawn.monsterType)))
        error(`${at}.monsters[${j}].monsterType(${spawn.monsterType}) 이 몬스터 정의(n3.v1.MonsterDef)에 없습니다`);
    });
  });
}

/** 스테이지와 방 번호는 1부터 빠짐없이 이어져야 한다 (중간 파일이 빠지면 그 방을 건너뛰게 됨) */
function checkOrder(positions: readonly MapPosition[]): string[] {
  const problems: string[] = [];
  let stage = 0;
  let room = 0;
  const pad = (n: number) => String(n).padStart(2, '0');
  for (const p of [...positions].sort(comparePosition)) {
    if (p.stage === Infinity) {
      if (stage === 0) problems.push('stage_boss 앞에 stage_01_01 이 없습니다');
      continue;
    }
    const next = p.stage === stage ? [stage, room + 1] : [stage + 1, 1];
    if (p.stage !== next[0] || p.room !== next[1])
      problems.push(`맵 번호가 이어지지 않습니다: ${p.stageId}_${pad(p.room)} 앞에 stage_${pad(next[0])}_${pad(next[1])} 이 없습니다`);
    stage = p.stage;
    room = p.room;
  }
  return problems;
}

/** 값이 없거나 null 인 google.protobuf.Value */
function isEmpty(value: Value | undefined): boolean {
  return value === undefined || value.kind.case === undefined || value.kind.case === 'nullValue';
}

function duplicates(values: string[]): string[] {
  const seen = new Set<string>();
  const twice = new Set<string>();
  for (const v of values) (seen.has(v) ? twice : seen).add(v);
  return [...twice];
}
