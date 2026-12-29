import { readdir, readFile, stat } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRegistry, fromJson, type DescFile, type DescMessage, type MessageShape, type Registry } from '@bufbuild/protobuf';
import { MapDefinitionSchema, type MapDefinition } from '../generated/n3/v1/map_pb.js';
import { MonsterDefSchema, type MonsterDef } from '../generated/n3/v1/monster_pb.js';
import { checkBattleDefs } from './battleDefs.js';
import { checkMaps } from './mapCheck.js';

// 기획 콘텐츠(JSON)를 서버 시작 시 한 번 읽어 메모리에 둔다. 방이 시작되면 이 원본을 전투 서버로 보낸다.
// - 위치: content/<메시지 전체 이름>/<이름>.json  (예: content/n3.v1.StageDefinition/stage_1.json)
// - 내용: 그 .proto 메시지의 표준 JSON 형식. 없는 필드·틀린 형식이 있으면 서버가 시작되지 않는다
// - 규칙은 GRAFTWAKE/Content 와 같다. 작성 규칙: content/README.md

export const CONTENT_EXTENSION = '.json';

/** 콘텐츠 검사 실패. 문제를 모두 모아 한 번에 알려 준다 */
export class ContentError extends Error {
  constructor(readonly problems: string[]) {
    super(`콘텐츠 오류 ${problems.length}건\n` + problems.map((p) => `- ${p}`).join('\n'));
  }
}

export interface ContentEntry<Desc extends DescMessage = DescMessage> {
  name: string; // 파일 이름 (확장자 제외)
  file: string; // 원본 경로 (오류 메시지용)
  message: MessageShape<Desc>;
}

/** 읽어 둔 콘텐츠. 서버 실행 중에는 바뀌지 않는다 (바꾸려면 파일 수정 후 재시작) */
export class ContentSet {
  /** warnings: 시작은 막지 않는 알림 (아직 정해지지 않은 맵 배치 값 등). 시작 로그·content:check 에 나온다 */
  constructor(
    private readonly byType: ReadonlyMap<string, ReadonlyMap<string, ContentEntry>>,
    readonly warnings: readonly string[] = [],
  ) {}

  /** 이 메시지 종류의 콘텐츠 하나. 없으면 undefined */
  get<Desc extends DescMessage>(schema: Desc, name: string): MessageShape<Desc> | undefined {
    return this.byType.get(schema.typeName)?.get(name)?.message as MessageShape<Desc> | undefined;
  }

  /** 이 메시지 종류의 콘텐츠 전체 (이름순) */
  list<Desc extends DescMessage>(schema: Desc): ContentEntry<Desc>[] {
    return [...(this.byType.get(schema.typeName)?.values() ?? [])] as ContentEntry<Desc>[];
  }

  /** 종류별 개수 (로그용) */
  summary(): Record<string, number> {
    return Object.fromEntries([...this.byType].map(([type, entries]) => [type, entries.size]));
  }

  get size(): number {
    return [...this.byType.values()].reduce((n, m) => n + m.size, 0);
  }
}

/** src/generated 의 모든 .proto 파일로 메시지 이름 → 디스크립터 목록을 만든다 (새 .proto 도 자동 포함) */
export async function protocolRegistry(): Promise<Registry> {
  const dir = fileURLToPath(new URL('../generated/n3/v1/', import.meta.url));
  const modules = (await readdir(dir)).filter((f) => /_pb\.(js|ts)$/.test(f) && !f.endsWith('.d.ts'));
  const files: DescFile[] = [];
  for (const module of modules) {
    const exports = (await import(new URL(`../generated/n3/v1/${module}`, import.meta.url).href)) as Record<string, unknown>;
    for (const [key, value] of Object.entries(exports)) if (key.startsWith('file_')) files.push(value as DescFile);
  }
  return createRegistry(...files);
}

/**
 * content 폴더를 모두 읽고 검사한다. 문제가 하나라도 있으면 ContentError (모든 문제 포함).
 * 폴더가 없으면 오류다 (배포 이미지에 빠진 경우를 잡기 위함). 빈 폴더는 정상이다.
 */
export async function loadContent(dir: string, registry?: Registry): Promise<ContentSet> {
  const types = registry ?? (await protocolRegistry());
  const problems: string[] = [];
  const byType = new Map<string, Map<string, ContentEntry>>();

  if (!(await isDirectory(dir))) throw new ContentError([`콘텐츠 폴더가 없습니다: ${dir}`]);

  for (const folder of (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!folder.isDirectory()) continue; // README.md 등
    const schema = types.getMessage(folder.name);
    if (!schema) {
      problems.push(`${folder.name}/: .proto 에 이런 메시지가 없습니다 (폴더 이름은 메시지 전체 이름, 예: n3.v1.MapDefinition)`);
      continue;
    }
    const entries = new Map<string, ContentEntry>();
    const files = (await readdir(join(dir, folder.name), { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name));
    for (const file of files) {
      const rel = `${folder.name}/${file.name}`;
      if (!file.isFile() || extname(file.name) !== CONTENT_EXTENSION) {
        problems.push(`${rel}: ${CONTENT_EXTENSION} 파일만 둘 수 있습니다`);
        continue;
      }
      const path = join(dir, folder.name, file.name);
      try {
        const json = JSON.parse(await readFile(path, 'utf8')) as Parameters<typeof fromJson>[1];
        entries.set(basename(file.name, CONTENT_EXTENSION), {
          name: basename(file.name, CONTENT_EXTENSION),
          file: rel,
          message: fromJson(schema, json, { registry: types }),
        });
      } catch (err) {
        problems.push(`${rel}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    byType.set(schema.typeName, entries);
  }

  // 형식 다음에 내용 검사 (맵: src/content/mapCheck.ts)
  const maps = [...(byType.get(MapDefinitionSchema.typeName)?.values() ?? [])].map((e) => ({ file: e.file, message: e.message as MapDefinition }));
  const monsters = [...(byType.get(MonsterDefSchema.typeName)?.values() ?? [])].flatMap((e) => (e.message as MonsterDef).monsters.map((m) => m.id));
  const checked = checkMaps(maps, monsters.length > 0 ? new Set(monsters) : undefined);
  // 플레이어·몬스터 정의: src/content/battleDefs.ts
  const defs = checkBattleDefs(new ContentSet(byType));
  problems.push(...checked.problems, ...defs.problems);

  if (problems.length > 0) throw new ContentError(problems);
  return new ContentSet(byType, [...checked.warnings, ...defs.warnings]);
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

// ---- 서버 전체에서 쓰는 현재 콘텐츠 (index.ts 가 시작 시 한 번 설정) ----

let current: ContentSet | undefined;

export function setContent(next: ContentSet | undefined): void {
  current = next;
}

/** 시작 시 읽은 콘텐츠. 아직 읽지 않았으면 빈 콘텐츠 (DB·콘텐츠 없는 테스트) */
export function content(): ContentSet {
  return current ?? new ContentSet(new Map());
}
