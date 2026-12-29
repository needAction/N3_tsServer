import { MonsterDefSchema, type MonsterDef } from '../generated/n3/v1/monster_pb.js';
import { PlayerDefSchema, type PlayerDef } from '../generated/n3/v1/player_pb.js';
import type { ContentSet } from './store.js';

// 플레이어·몬스터 정의(n3.v1.PlayerDef, n3.v1.MonsterDef). 맵과 달리 고르지 않고 모든 방이 같은 파일 하나를 쓴다.

/** 전투 정보(BattleSetup)에 넣을 정의. 콘텐츠가 없으면 undefined (테스트·콘텐츠 없는 환경) */
export function battleDefs(content: ContentSet): { playerInfo?: PlayerDef; monsterInfo?: MonsterDef } {
  return {
    playerInfo: content.list(PlayerDefSchema)[0]?.message,
    monsterInfo: content.list(MonsterDefSchema)[0]?.message,
  };
}

/** 몬스터 전투 동작. 기획에서 정한 5가지 (proto MonsterActions 와 같은 이름) */
const ACTIONS = ['idle', 'run', 'warningSigns', 'attack', 'death'] as const;

/** 내용 검사. problems 는 시작을 막고, warnings 는 아직 정해지지 않은 값의 알림이다. 파일이 여러 개면 어느 것을 보낼지 알 수 없고, id 가 비었거나 겹치면 전투 서버가 종류를 구분할 수 없다 */
export function checkBattleDefs(content: ContentSet): { problems: string[]; warnings: string[] } {
  const problems: string[] = [];
  const warnings: string[] = [];
  const players = content.list(PlayerDefSchema);
  const monsters = content.list(MonsterDefSchema);

  for (const [type, entries] of [[PlayerDefSchema.typeName, players], [MonsterDefSchema.typeName, monsters]] as const) {
    if (entries.length > 1) problems.push(`${type}/: 파일은 하나만 둘 수 있습니다 (${entries.map((e) => e.name).join(', ')})`);
  }
  const checkIds = (file: string, field: string, ids: string[]) => {
    if (ids.length === 0) problems.push(`${file}: ${field} 가 비어 있습니다`);
    if (ids.some((id) => !id.trim())) problems.push(`${file}: ${field} 에 id 가 빈 항목이 있습니다`);
    for (const id of new Set(ids.filter((id, i) => id.trim() && ids.indexOf(id) !== i))) problems.push(`${file}: ${field} 의 id ${id} 가 겹칩니다`);
  };
  for (const { file, message } of players) checkIds(file, 'weapons', message.weapons.map((w) => w.id));
  for (const { file, message } of monsters) checkIds(file, 'monsters', message.monsters.map((m) => m.id));
  for (const { file, message } of monsters) {
    for (const { id, actions } of message.monsters) {
      const missing = ACTIONS.filter((name) => !actions?.[name]);
      if (missing.length > 0) problems.push(`${file}: ${id} 의 actions 에 ${missing.join(', ')} 가 없습니다`);
      if (ACTIONS.some((name) => actions?.[name]?.animations.some((a) => !a.trim()))) problems.push(`${file}: ${id} 의 actions 에 빈 애니메이션 이름이 있습니다`);
      const undecided = ACTIONS.filter((name) => actions?.[name]?.animations.length === 0);
      if (undecided.length > 0) warnings.push(`${file}: ${id} 의 동작 애니메이션이 아직 없습니다 (${undecided.join(', ')})`);
    }
  }
  return { problems, warnings };
}
