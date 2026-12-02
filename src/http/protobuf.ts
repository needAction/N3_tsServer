import type { FastifyInstance, FastifyReply } from 'fastify';
import { create, fromBinary, toBinary, type DescMessage, type MessageInitShape, type MessageShape } from '@bufbuild/protobuf';

export const PROTOBUF_CONTENT_TYPE = 'application/x-protobuf';

/** application/x-protobuf 요청 본문을 Buffer 그대로 받도록 등록 */
export function registerProtobufParser(app: FastifyInstance): void {
  app.addContentTypeParser(PROTOBUF_CONTENT_TYPE, { parseAs: 'buffer' }, (_req, body, done) => {
    done(null, body);
  });
}

/** 요청 본문(Buffer)을 프로토버퍼 메시지로 디코딩 */
export function decodeBody<Desc extends DescMessage>(schema: Desc, body: unknown): MessageShape<Desc> {
  if (!(body instanceof Uint8Array)) throw new Error('protobuf body required');
  return fromBinary(schema, body);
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
