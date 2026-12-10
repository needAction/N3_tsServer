import type { FastifyInstance } from 'fastify';
import {
  LoginError,
  LoginRequestSchema,
  LoginResponseSchema,
  RegisterError,
  RegisterRequestSchema,
  RegisterResponseSchema,
} from '../../generated/n3/v1/auth_pb.js';
import { issueToken } from '../../session/tokens.js';
import { loginUser, registerUser, type LoginResult, type RegisterResult } from '../../session/users.js';
import { HttpError, protoRoute } from '../protobuf.js';
import { FixedWindowLimiter, type AuthRateLimits } from '../rateLimit.js';

const REGISTER_ERRORS: Record<RegisterResult, RegisterError> = {
  ok: RegisterError.UNSPECIFIED,
  id_taken: RegisterError.ID_TAKEN,
  invalid_id: RegisterError.INVALID_ID,
  invalid_password: RegisterError.INVALID_PASSWORD,
};

const LOGIN_ERRORS: Record<LoginResult, LoginError> = {
  ok: LoginError.UNSPECIFIED,
  invalid_id: LoginError.INVALID_ID,
  invalid_password: LoginError.INVALID_PASSWORD,
};

/** 빈도 제한에 걸리면 429 (응답 code 는 TOO_MANY_REQUESTS) */
function limit(limiter: FixedWindowLimiter, key: string): void {
  if (!limiter.hit(key)) throw new HttpError(429, 'too many requests');
}

/**
 * 회원가입, 로그인(성공 시 액세스 토큰 발급). 결과는 HTTP 200 + 응답의 error (0 = 성공). 비밀번호는 로그에 남기지 않는다.
 * 빈도 제한: IP 별, 로그인은 아이디별도. 넘으면 429 (비밀번호 대입, scrypt 부하 방지)
 */
export async function authRoutes(app: FastifyInstance, { rateLimits }: { rateLimits: AuthRateLimits }): Promise<void> {
  const loginPerIp = new FixedWindowLimiter(rateLimits.loginPerIp);
  const loginPerId = new FixedWindowLimiter(rateLimits.loginPerId);
  const registerPerIp = new FixedWindowLimiter(rateLimits.registerPerIp);

  // IP 제한은 본문을 디코딩하기 전에 건다
  const perIp = (limiter: FixedWindowLimiter) => async (req: { ip: string }) => limit(limiter, req.ip);

  protoRoute(
    app,
    { path: '/register', request: RegisterRequestSchema, response: RegisterResponseSchema, before: perIp(registerPerIp) },
    async ({ id, password }, req) => {
      const result = await registerUser(id, password);
      req.log.info({ id, result }, 'register');
      return { error: REGISTER_ERRORS[result] };
    },
  );

  protoRoute(
    app,
    { path: '/login', request: LoginRequestSchema, response: LoginResponseSchema, before: perIp(loginPerIp) },
    async ({ id, password }, req) => {
      if (!loginPerId.hit(id)) {
        req.log.warn({ ip: req.ip, id }, 'login rate limited'); // 같은 아이디로 비밀번호 대입 의심
        throw new HttpError(429, 'too many requests');
      }
      const result = await loginUser(id, password);
      req.log.info({ id, result }, 'login');
      if (result !== 'ok') return { error: LOGIN_ERRORS[result] };
      // 로그인할 때마다 새 토큰. 이 아이디의 이전 토큰은 무효가 된다. 토큰은 로그에 남기지 않는다
      const { token, expiresAt } = await issueToken(id);
      return { error: LoginError.UNSPECIFIED, accessToken: token, expiresAtMs: BigInt(expiresAt) };
    },
  );
}
