import type { FastifyInstance, FastifyReply } from 'fastify';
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

/** 클라이언트 잘못(400)으로 응답할 오류 */
export class BadRequestError extends Error {
  readonly statusCode = 400;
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
