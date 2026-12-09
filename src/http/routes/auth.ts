import type { FastifyInstance, FastifyReply } from 'fastify';
import { ErrorCode, ErrorResponseSchema } from '../../generated/n3/v1/common_pb.js';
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
import { decodeBody, sendProto } from '../protobuf.js';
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

const tooMany = (reply: FastifyReply) =>
  sendProto(reply, ErrorResponseSchema, { code: ErrorCode.TOO_MANY_REQUESTS, message: 'too many requests' }, 429);

/**
 * 회원가입, 로그인(성공 시 액세스 토큰 발급). 결과는 HTTP 200 + 응답의 error (0 = 성공). 비밀번호는 로그에 남기지 않는다.
 * 빈도 제한: IP 별, 로그인은 아이디별도. 넘으면 429 (비밀번호 대입, scrypt 부하 방지)
 */
export async function authRoutes(app: FastifyInstance, { rateLimits }: { rateLimits: AuthRateLimits }): Promise<void> {
  const loginPerIp = new FixedWindowLimiter(rateLimits.loginPerIp);
  const loginPerId = new FixedWindowLimiter(rateLimits.loginPerId);
  const registerPerIp = new FixedWindowLimiter(rateLimits.registerPerIp);

  app.post('/register', async (req, reply) => {
    if (!registerPerIp.hit(req.ip)) return tooMany(reply);
    const { id, password } = decodeBody(RegisterRequestSchema, req.body);
    const result = await registerUser(id, password);
    req.log.info({ id, result }, 'register');
    return sendProto(reply, RegisterResponseSchema, { error: REGISTER_ERRORS[result] });
  });

  app.post('/login', async (req, reply) => {
    if (!loginPerIp.hit(req.ip)) return tooMany(reply);
    const { id, password } = decodeBody(LoginRequestSchema, req.body);
    if (!loginPerId.hit(id)) {
      req.log.warn({ id }, 'login rate limited');
      return tooMany(reply);
    }
    const result = await loginUser(id, password);
    req.log.info({ id, result }, 'login');
    if (result !== 'ok') return sendProto(reply, LoginResponseSchema, { error: LOGIN_ERRORS[result] });
    // 로그인할 때마다 새 토큰. 이 아이디의 이전 토큰은 무효가 된다. 토큰은 로그에 남기지 않는다
    const { token, expiresAt } = await issueToken(id);
    return sendProto(reply, LoginResponseSchema, { error: LoginError.UNSPECIFIED, accessToken: token, expiresAtMs: BigInt(expiresAt) });
  });
}
