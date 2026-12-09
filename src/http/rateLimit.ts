// 요청 빈도 제한 (메모리, 서버 1대 기준). 키마다 고정 창(windowMs) 안에서 limit 번까지 허용한다.
// 로그인·가입처럼 비싼(scrypt) 요청과 비밀번호 대입을 막는 데 쓴다.

export interface RateLimit {
  limit: number;
  windowMs: number;
}

const MAX_KEYS = 50_000; // 키가 이보다 많아지면 지난 창을 정리한다

export class FixedWindowLimiter {
  private readonly hits = new Map<string, { start: number; count: number }>();

  constructor(private readonly rule: RateLimit) {}

  /** 허용되면 true. 거절된 요청도 센다 (계속 두드리면 창이 끝날 때까지 막힘) */
  hit(key: string, now = Date.now()): boolean {
    if (this.hits.size >= MAX_KEYS) this.prune(now);
    let entry = this.hits.get(key);
    if (!entry || now - entry.start >= this.rule.windowMs) {
      entry = { start: now, count: 0 };
      this.hits.set(key, entry);
    }
    entry.count++;
    return entry.count <= this.rule.limit;
  }

  private prune(now: number): void {
    for (const [key, entry] of this.hits) if (now - entry.start >= this.rule.windowMs) this.hits.delete(key);
  }
}

/** 로그인·가입 제한 기본값 (분당) */
export interface AuthRateLimits {
  loginPerIp: RateLimit;
  loginPerId: RateLimit;
  registerPerIp: RateLimit;
}

const MINUTE = 60_000;
export const DEFAULT_AUTH_RATE_LIMITS: AuthRateLimits = {
  loginPerIp: { limit: 30, windowMs: MINUTE },
  loginPerId: { limit: 10, windowMs: MINUTE }, // 한 계정 비밀번호 대입
  registerPerIp: { limit: 10, windowMs: MINUTE },
};
