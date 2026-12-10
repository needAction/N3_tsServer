import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { create, fromBinary, toBinary, type DescMessage, type MessageInitShape, type MessageShape } from '@bufbuild/protobuf';

export const PROTOBUF_CONTENT_TYPE = 'application/x-protobuf';

/** application/x-protobuf 요청 본문을 Buffer 그대로 받도록 등록 */
export function registerProtobufParser(app: FastifyInstance): void {
  app.addContentTypeParser(PROTOBUF_CONTENT_TYPE, { parseAs: 'buffer' }, (_req, body, done) => {
    done(null, body);
  });
}

// 요청 본문 상한. 지금 요청 메시지는 모두 수백 바이트 이하다 (Fastify 기본 1MB 대신)
export const BODY_LIMIT_BYTES = 8 * 1024;
// 디코딩한 요청의 문자열·목록 상한. 넘으면 400 (아이디·방 ID 등이 비정상적으로 긴 요청 차단)
export const MAX_STRING_LENGTH = 256;
export const MAX_LIST_LENGTH = 32;

/** 이 상태 코드로 응답할 오류. 서버의 오류 처리기가 n3.v1.ErrorResponse 로 바꿔 보낸다 */
export class HttpError extends Error {
  constructor(
    readonly statusCode: number,
    message: string,
  ) {
    super(message);
  }
}

/** 클라이언트 잘못(400)으로 응답할 오류 */
export class BadRequestError extends HttpError {
  constructor(message: string) {
    super(400, message);
  }
}

/** 요청 본문(Buffer)을 프로토버퍼 메시지로 디코딩. 형식이 틀리거나 값이 너무 길면 400 */
export function decodeBody<Desc extends DescMessage>(schema: Desc, body: unknown): MessageShape<Desc> {
  if (!(body instanceof Uint8Array)) throw new BadRequestError('protobuf body required');
  let message: MessageShape<Desc>;
  try {
    message = fromBinary(schema, body);
  } catch {
    throw new BadRequestError('invalid protobuf body');
  }
  for (const [name, value] of Object.entries(message as Record<string, unknown>)) {
    if (typeof value === 'string' && value.length > MAX_STRING_LENGTH) throw new BadRequestError(`${name} is too long`);
    if (Array.isArray(value)) {
      if (value.length > MAX_LIST_LENGTH) throw new BadRequestError(`${name} has too many items`);
      if (value.some((v) => typeof v === 'string' && v.length > MAX_STRING_LENGTH)) throw new BadRequestError(`${name} item is too long`);
    }
  }
  return message;
}

/** 프로토버퍼 메시지로 응답 */
export function sendProto<Desc extends DescMessage>(
  reply: FastifyReply,
  schema: Desc,
  init: MessageInitShape<Desc>,
  statusCode = 200,
): FastifyReply {
  const bytes = toBinary(schema, create(schema, init));
  return reply.code(statusCode).type(PROTOBUF_CONTENT_TYPE).send(Buffer.from(bytes));
}

type RequestOf<Req> = Req extends DescMessage ? MessageShape<Req> : undefined;
type ResponseOf<Res> = Res extends DescMessage ? MessageInitShape<Res> : void;

export interface ProtoRouteSpec<Req extends DescMessage | undefined, Res extends DescMessage | undefined> {
  /** 기본 post */
  method?: 'get' | 'post';
  path: string;
  /** 요청 본문 메시지. 없으면 본문을 읽지 않는다 */
  request?: Req;
  /** true 면 본문 없이 보내도 된다 (빈 메시지로 처리) */
  requestOptional?: boolean;
  /** 응답 메시지. 없으면 204 (본문 없음) */
  response?: Res;
  /** 본문을 읽기 전에 할 검사 (빈도 제한 등). HttpError 를 던지면 거기서 끝난다 */
  before?: (req: FastifyRequest) => void | Promise<void>;
}

/**
 * protobuf API 하나를 등록한다. 본문 디코딩(형식·길이 검사 포함)과 응답 인코딩을 여기서 하므로
 * 핸들러는 디코딩된 요청을 받아 응답 메시지(값)만 돌려주면 된다. 다른 상태로 끝내려면 HttpError 를 던진다.
 */
export function protoRoute<Req extends DescMessage | undefined = undefined, Res extends DescMessage | undefined = undefined>(
  app: FastifyInstance,
  spec: ProtoRouteSpec<Req, Res>,
  handler: (body: RequestOf<Req>, req: FastifyRequest) => ResponseOf<Res> | Promise<ResponseOf<Res>>,
): void {
  const { method = 'post', path, request, requestOptional = false, response, before } = spec;
  app.route({
    method: method.toUpperCase() as 'GET' | 'POST',
    url: path,
    handler: async (req, reply) => {
      await before?.(req);
      const body = request && !(requestOptional && req.body === undefined) ? decodeBody(request, req.body) : request && create(request);
      const result = await handler(body as RequestOf<Req>, req);
      return response ? sendProto(reply, response as DescMessage, result as MessageInitShape<DescMessage>) : reply.code(204).send();
    },
  });
}
