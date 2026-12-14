// PlayerInput.seq (optional uint32, tag 3) 코덱 확인. DB·서버 시작 없음.
// 예전 패킷(seq 없음)이 그대로 읽히고 seq가 없다고 구분되는지, seq 0·uint32 최대값이 실제로 직렬화되는지, 이동 필드가 그대로인지 본다.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { create, fromBinary, isFieldSet, toBinary } from '@bufbuild/protobuf';
import { PlayerInputSchema } from '../src/generated/n3/v1/battle_pb.js';

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex');
// 전투 서버 BattleServer.InputMaxBytes
const inputMaxBytes = 64;

test('seq 필드는 tag 3', () => {
  assert.equal(PlayerInputSchema.field.seq.number, 3);
});

test('예전 패킷(move만)은 그대로 읽히고 seq 없음', () => {
  // 예전 생성 코드가 만든 바이트: move_x=0.5 (0x0d 0000003f), move_z=-1 (0x15 000080bf)
  const legacy = Buffer.from('0d0000003f15000080bf', 'hex');
  const input = fromBinary(PlayerInputSchema, legacy);
  assert.equal(input.moveX, 0.5);
  assert.equal(input.moveZ, -1);
  assert.equal(isFieldSet(input, PlayerInputSchema.field.seq), false);
  assert.equal(input.seq, undefined);
  // seq를 넣지 않고 만들면 예전과 같은 바이트
  assert.equal(hex(toBinary(PlayerInputSchema, create(PlayerInputSchema, { moveX: 0.5, moveZ: -1 }))), hex(legacy));
});

test('seq 0도 명시적으로 직렬화된다 (0x18 0x00)', () => {
  const bytes = toBinary(PlayerInputSchema, create(PlayerInputSchema, { moveX: 0.5, moveZ: -1, seq: 0 }));
  assert.equal(hex(bytes), '0d0000003f15000080bf1800');
  const back = fromBinary(PlayerInputSchema, bytes);
  assert.equal(isFieldSet(back, PlayerInputSchema.field.seq), true);
  assert.equal(back.seq, 0);
  assert.equal(back.moveX, 0.5);
  assert.equal(back.moveZ, -1);
});

test('seq uint32 최대값 왕복, 서버 입력 크기 한도 안', () => {
  const max = 0xffffffff;
  const moveX = Math.fround(-0.6);
  const moveZ = Math.fround(0.8);
  const bytes = toBinary(PlayerInputSchema, create(PlayerInputSchema, { moveX, moveZ, seq: max }));
  assert.ok(hex(bytes).endsWith('18ffffffff0f'), hex(bytes));
  assert.ok(bytes.length <= inputMaxBytes, `${bytes.length} bytes`);
  const back = fromBinary(PlayerInputSchema, bytes);
  assert.equal(back.seq, max);
  assert.equal(back.moveX, moveX);
  assert.equal(back.moveZ, moveZ);
});
