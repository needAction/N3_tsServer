import { format } from 'node:util';
import { logFiles } from './files.js';

// 로그 시각: 한국 시간(KST, UTC+9). 컨테이너에 시간대 데이터가 없어도 되도록 UTC 에 9시간을 더해 만든다.
const KST_OFFSET_MS = 9 * 60 * 60 * 1000;

/** 예: 2026-12-11T17:05:01.123+09:00 */
export function kstIso(ms = Date.now()): string {
  return new Date(ms + KST_OFFSET_MS).toISOString().replace('Z', '+09:00');
}

/** pino(Fastify 로거) timestamp 옵션: "time" 필드를 KST 문자열로 */
export const kstTimestamp = (): string => `,"time":"${kstIso()}"`;

/** console.log/warn/error 앞에 KST 시각을 붙이고 로그 파일에도 남긴다 (서버 실행 시 한 번) */
export function stampConsole(): void {
  for (const method of ['log', 'warn', 'error'] as const) {
    const original = console[method].bind(console);
    console[method] = (...args: unknown[]) => {
      const stamp = `[${kstIso()}]`;
      original(stamp, ...args);
      logFiles()?.write(`${stamp} ${format(...args)}`);
    };
  }
}
