// 로그 파일: 표준 출력과 별도로 날짜별 파일(<dir>/<prefix>-YYYY-MM-DD.log, 한국 날짜)에 남기고,
// 보관 기간(기본 3일)이 지난 파일은 지운다. docker logs 는 재시작·컨테이너 교체 때 사라지므로 확인용 파일을 따로 둔다.
import { appendFileSync, mkdirSync, readdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { kstIso } from './time.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const CLEAN_INTERVAL_MS = 60 * 60 * 1000;

export interface LogFiles {
  write(text: string): void;
  /** 보관 기간이 지난 파일을 지우고 지운 파일 이름을 돌려준다 */
  clean(nowMs?: number): string[];
  stop(): void;
}

let active: LogFiles | undefined;

/** 현재 로그 파일 (없으면 파일에 쓰지 않음) */
export function logFiles(): LogFiles | undefined {
  return active;
}

/** 한국 날짜 YYYY-MM-DD */
function kstDate(ms: number): string {
  return kstIso(ms).slice(0, 10);
}

/** 보관 기간이 지난 로그 파일 이름 (오늘 기준 retentionDays 일 전 날짜 이하) */
export function expiredLogFiles(names: string[], prefix: string, retentionDays: number, nowMs: number): string[] {
  const pattern = new RegExp(`^${prefix}-(\\d{4}-\\d{2}-\\d{2})\\.log$`);
  const cutoff = kstDate(nowMs - retentionDays * DAY_MS);
  return names.filter((name) => {
    const date = pattern.exec(name)?.[1];
    return date !== undefined && date <= cutoff;
  });
}

/**
 * dir 에 prefix-날짜.log 로 쓴다. retentionDays=3 이면 오늘 기준 3일 전 날짜(이하) 파일을 지운다
 * (예: 12-11 에는 12-08 이전 파일 삭제, 12-09·12-10·12-11 만 남음). 시작할 때와 1시간마다 정리한다.
 */
export function startLogFiles(dir: string, prefix: string, retentionDays: number): LogFiles {
  mkdirSync(dir, { recursive: true });
  let failed = false;

  const files: LogFiles = {
    write(text) {
      try {
        appendFileSync(join(dir, `${prefix}-${kstDate(Date.now())}.log`), text.endsWith('\n') ? text : `${text}\n`);
        failed = false;
      } catch (err) {
        // 디스크 문제로 파일 쓰기가 안 돼도 서버는 계속 돈다 (표준 출력 로그는 남음). 실패는 한 번만 알린다
        if (!failed) process.stderr.write(`[log] 로그 파일 쓰기 실패: ${(err as Error).message}\n`);
        failed = true;
      }
    },
    clean(nowMs = Date.now()) {
      const removed: string[] = [];
      for (const name of expiredLogFiles(readdirSync(dir), prefix, retentionDays, nowMs)) {
        try {
          unlinkSync(join(dir, name));
          removed.push(name);
        } catch {
          // 다음 정리 때 다시 시도
        }
      }
      return removed;
    },
    stop() {
      clearInterval(timer);
      if (active === files) active = undefined;
    },
  };

  const runClean = () => {
    const removed = files.clean();
    if (removed.length) console.log(`[log] 보관 기간(${retentionDays}일) 지난 로그 파일 삭제: ${removed.join(', ')}`);
  };
  const timer = setInterval(runClean, CLEAN_INTERVAL_MS);
  timer.unref();
  active = files;
  runClean();
  return files;
}

/** Fastify(pino) 로거 출력: 표준 출력 + 로그 파일 */
export const loggerStream = {
  write(line: string): void {
    process.stdout.write(line);
    active?.write(line);
  },
};
