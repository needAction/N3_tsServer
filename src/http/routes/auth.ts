import type { FastifyInstance } from 'fastify';
import {
  LoginError,
  LoginRequestSchema,
  LoginResponseSchema,
  RegisterError,
  RegisterRequestSchema,
  RegisterResponseSchema,
} from '../../generated/n3/v1/auth_pb.js';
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

/** 회원가입, 로그인. 결과는 HTTP 200 + 응답의 error (0 = 성공). 비밀번호는 로그에 남기지 않는다. */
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
    return sendProto(reply, LoginResponseSchema, { error: LOGIN_ERRORS[result] });
  });
}
