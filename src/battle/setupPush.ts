import { create, fromBinary, toBinary, type MessageShape } from '@bufbuild/protobuf';
import { timingSafeEqual } from 'node:crypto';
import { ErrorResponseSchema } from '../generated/n3/v1/common_pb.js';
import { BattleSetupAckSchema, BattleSetupSchema } from '../generated/n3/v1/internal_pb.js';

// 방이 시작될 때 메인 서버가 전투 서버로 전투 준비 정보(BattleSetup)를 밀어 넣는다 (proto/n3/v1/internal.proto).
// 전투 서버는 받은 바이트로 sha256 을 다시 계산해 확인하고 BattleSetupAck 로 답한다.
// 메인 서버는 ack 의 room_id·map_sha256 이 보낸 값과 같을 때만 성공으로 본다.

export type BattleSetup = MessageShape<typeof BattleSetupSchema>;

const PROTOBUF = 'application/x-protobuf';

/** 밀어 넣기 실패. reason 은 로그용 (키 값 등 비밀은 넣지 않는다) */
export class BattlePushError extends Error {
  constructor(
    readonly reason: string,
    readonly retryable: boolean,
  ) {
    super(`battle setup push failed: ${reason}`);
  }
}

export interface BattleSetupPusher {
  /** 성공하면 끝, 실패하면 BattlePushError (재시도를 모두 쓴 뒤) */
  push(setup: BattleSetup): Promise<void>;
}

export interface PushLogger {
  info(obj: object, msg: string): void;
  warn(obj: object, msg: string): void;
  error(obj: object, msg: string): void;
}

export interface HttpPusherOptions {
  url: string; // 전투 서버 내부 주소, 예: http://battle:7780 (끝에 /battles/setup 을 붙인다)
  internalApiKey: string;
  log: PushLogger;
  timeoutMs?: number; // 한 번 보낼 때 응답을 기다리는 시간
  retryDelaysMs?: number[]; // 재시도 전 대기. 길이 = 재시도 횟수
  fetch?: typeof fetch; // 테스트용
}

export const DEFAULT_PUSH_TIMEOUT_MS = 1500; // 내부망에서 보통 수십 ms. 꺼진 컨테이너는 연결 거부 없이 멈춰 있어 짧게 둔다 (최악 약 6초 = 1.5초 × 3 + 대기 1.3초)
export const DEFAULT_PUSH_RETRY_DELAYS_MS = [300, 1000];

/**
 * HTTP 로 밀어 넣는다. 응답별 처리
 * - 200 + ack(room_id·map_sha256·stage_map_sha256 일치): 성공
 * - 200 인데 ack 를 읽을 수 없거나 값이 다름: 전달 중 손상으로 보고 재시도
 * - 연결 실패·시간 초과·429·5xx: 재시도
 * - 400(전투 서버가 데이터 확인 실패), 401(내부 키 불일치), 409(같은 방이 다른 내용으로 이미 진행 중), 그 밖: 바로 실패
 */
export function httpBattleSetupPusher(options: HttpPusherOptions): BattleSetupPusher {
  const url = options.url.replace(/\/+$/, '') + '/battles/setup';
  const timeoutMs = options.timeoutMs ?? DEFAULT_PUSH_TIMEOUT_MS;
  const delays = options.retryDelaysMs ?? DEFAULT_PUSH_RETRY_DELAYS_MS;
  const doFetch = options.fetch ?? fetch;
  const { log } = options;

  async function once(setup: BattleSetup, body: Uint8Array): Promise<void> {
    let res: Response;
    let payload: Uint8Array;
    try {
      res = await doFetch(url, {
        method: 'POST',
        headers: { 'content-type': PROTOBUF, 'x-internal-key': options.internalApiKey },
        body: Buffer.from(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
      payload = new Uint8Array(await res.arrayBuffer());
    } catch (err) {
      const name = err instanceof Error ? err.name : 'Error';
      throw new BattlePushError(name === 'TimeoutError' ? `응답 없음 (${timeoutMs}ms)` : `연결 실패 (${name})`, true);
    }

    if (res.status === 200) {
      let ack;
      try {
        ack = fromBinary(BattleSetupAckSchema, payload);
      } catch {
        throw new BattlePushError('ack 를 읽을 수 없음', true);
      }
      if (ack.roomId !== setup.roomId) throw new BattlePushError(`ack room_id 다름 (${ack.roomId})`, true);
      if (!sameBytes(ack.mapSha256, setup.mapSha256)) throw new BattlePushError('ack map_sha256 다름 (전달 중 맵 데이터 손상)', true);
      // stage 를 읽지 않는 예전 전투 서버는 비워서 답한다. 그때는 첫 맵만 확인된 상태로 시작한다
      const sent = setup.stage?.maps ?? [];
      const got = ack.stageMapSha256;
      if (got.length > 0 && (got.length !== sent.length || !got.every((hash, i) => sameBytes(hash, sent[i].mapSha256))))
        throw new BattlePushError('ack stage_map_sha256 다름 (전달 중 스테이지 맵 데이터 손상)', true);
      if (got.length === 0 && sent.length > 1)
        log.warn({ roomId: setup.roomId, stageId: setup.stage?.stageId, maps: sent.length }, '전투 서버가 스테이지 맵을 확인하지 않음 (stage 를 읽지 않는 버전). 첫 맵만 확인됨');
      return;
    }

    const detail = errorMessage(payload);
    const reason = `HTTP ${res.status}${detail ? ` ${detail}` : ''}`;
    if (res.status === 429 || res.status >= 500) throw new BattlePushError(reason, true);
    if (res.status === 401) throw new BattlePushError(`${reason} (INTERNAL_API_KEY 가 전투 서버와 다름)`, false);
    throw new BattlePushError(reason, false);
  }

  return {
    async push(setup) {
      const body = toBinary(BattleSetupSchema, create(BattleSetupSchema, setup));
      const ctx = {
        roomId: setup.roomId,
        roomNo: setup.roomNo,
        players: setup.playerIds.join(','),
        bytes: body.length,
        mapSha256: Buffer.from(setup.mapSha256).toString('hex').slice(0, 16),
        stageMaps: setup.stage?.maps.map((m) => m.mapId).join(',') ?? '없음',
        // 함께 보낸 플레이어·몬스터 정의의 기획 버전 (없으면 '없음')
        playerInfo: setup.playerInfo?.sourceRevision ?? '없음',
        monsterInfo: setup.monsterInfo?.sourceRevision ?? '없음',
      };
      for (let attempt = 0; ; attempt++) {
        try {
          await once(setup, body);
          log.info({ ...ctx, attempts: attempt + 1 }, 'battle setup pushed: 전투 서버 확인(ack) 완료, 방 STARTED');
          return;
        } catch (err) {
          if (!(err instanceof BattlePushError)) throw err;
          const last = !err.retryable || attempt >= delays.length;
          (last ? log.error : log.warn).call(
            log,
            { ...ctx, attempt: attempt + 1, reason: err.reason, retry: !last },
            last ? 'battle setup push failed: 포기, 방을 WAITING 으로 되돌리고 503' : 'battle setup push failed: 다시 시도',
          );
          if (last) throw err;
          await new Promise((r) => setTimeout(r, delays[attempt]));
        }
      }
    },
  };
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.length > 0 && timingSafeEqual(a, b);
}

/** 전투 서버의 ErrorResponse 본문이면 message 를 꺼낸다 (로그용, 길이 제한) */
function errorMessage(payload: Uint8Array): string {
  try {
    return fromBinary(ErrorResponseSchema, payload).message.slice(0, 200);
  } catch {
    return '';
  }
}
