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
import { decodeBody, sendProto } from '../protobuf.js';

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

/** 회원가입, 로그인(성공 시 액세스 토큰 발급). 결과는 HTTP 200 + 응답의 error (0 = 성공). 비밀번호는 로그에 남기지 않는다. */
export async function authRoutes(app: FastifyInstance): Promise<void> {
  app.post('/register', async (req, reply) => {
    const { id, password } = decodeBody(RegisterRequestSchema, req.body);
    const result = await registerUser(id, password);
    req.log.info({ id, result }, 'register');
    return sendProto(reply, RegisterResponseSchema, { error: REGISTER_ERRORS[result] });
  });

  app.post('/login', async (req, reply) => {
    const { id, password } = decodeBody(LoginRequestSchema, req.body);
    const result = await loginUser(id, password);
    req.log.info({ id, result }, 'login');
    if (result !== 'ok') return sendProto(reply, LoginResponseSchema, { error: LOGIN_ERRORS[result] });
    // 로그인할 때마다 새 토큰. 이 아이디의 이전 토큰은 무효가 된다. 토큰은 로그에 남기지 않는다
    const { token, expiresAt } = await issueToken(id);
    return sendProto(reply, LoginResponseSchema, { error: LoginError.UNSPECIFIED, accessToken: token, expiresAtMs: BigInt(expiresAt) });
  });
}
