import { parseSigningKey } from './battle/tickets.js';
import { startLogFiles } from './log/files.js';
import { stampConsole } from './log/time.js';
import { config } from './config/index.js';
import { loadContent, setContent } from './content/store.js';
import { connectMongo, closeMongo } from './db/mongo.js';
import { buildInternalServer, buildServer } from './http/server.js';
import { httpBattleSetupPusher } from './battle/setupPush.js';
import { setBattleSetupPusher, setStartedRoomStore } from './matchmaking/rooms.js';
import { ensureSessionIndexes, mongoTokenStore, setTokenStore } from './session/tokens.js';
import { ensureStartedRoomIndexes, mongoStartedRoomStore, restoreStartedRooms } from './matchmaking/startedRooms.js';

async function main() {
  // console 로그에도 한국 시간을 붙인다 (Fastify 로그는 server.ts 에서)
  stampConsole();
  // 로그 파일: 날짜별로 남기고 보관 기간(기본 3일)이 지나면 지운다
  if (config.logDir) {
    startLogFiles(config.logDir, 'main', config.logRetentionDays);
    console.log(`[log] 로그 파일: ${config.logDir}/main-YYYY-MM-DD.log (한국 날짜), ${config.logRetentionDays}일 보관`);
  }

  // 전투 입장권 서명 키를 먼저 확인한다. 없거나 형식이 틀리면 종료
  parseSigningKey(config.battleTicketSigningKey);

  // 기획 콘텐츠를 먼저 읽고 검사한다. 틀린 곳이 있으면 DB 에 붙기 전에 종료 (오류 목록 출력)
  const loaded = await loadContent(config.contentDir);
  setContent(loaded);
  console.log(`[content] ${loaded.size} item(s) from ${config.contentDir}`, loaded.summary());
  for (const warning of loaded.warnings) console.warn(`[content] 경고: ${warning}`);

  await connectMongo();

  // 시작된 방: 저장소 연결 후, 재시작 전에 진행 중이던 방을 되살린다 (docs/DEPLOYMENT.md 3.1)
  setStartedRoomStore(mongoStartedRoomStore());
  await ensureStartedRoomIndexes();
  const restored = await restoreStartedRooms();

  // 액세스 토큰: 서버를 다시 시작해도 로그인 상태가 유지되도록 MongoDB 에 둔다
  setTokenStore(mongoTokenStore());
  await ensureSessionIndexes();

  const app = buildServer();
  await app.listen({ host: '0.0.0.0', port: config.port });
  // 내부 API 는 별도 포트. 공개 포트에는 /internal/* 가 없다
  const internal = buildInternalServer();
  await internal.listen({ host: config.internalHost, port: config.internalPort });
  app.log.info(`restored ${restored} started room(s)`);

  // 방 시작 시 전투 서버로 전투 정보를 밀어 넣는다. 주소가 없으면 전투 서버가 가져가는 예비 경로만 쓴다
  if (config.battleServerUrl) {
    setBattleSetupPusher(httpBattleSetupPusher({ url: config.battleServerUrl, internalApiKey: config.internalApiKey, log: app.log }));
    app.log.info(`battle setup push -> ${config.battleServerUrl}`);
  } else {
    app.log.warn('BATTLE_SERVER_URL is empty: battle setup is not pushed (battle server pulls it on first join)');
  }

  // 종료는 한 번만 진행한다 (Ctrl+C 연타, docker stop 뒤 추가 신호 등).
  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) {
      app.log.warn(`${signal} received, already shutting down`);
      return;
    }
    shuttingDown = true;
    app.log.info(`${signal} received, shutting down`);
    let exitCode = 0;
    // HTTP 서버를 닫은 뒤 MongoDB 를 닫는다. 앞 단계가 실패해도 MongoDB 는 닫는다.
    try {
      await Promise.all([app.close(), internal.close()]);
    } catch (err) {
      app.log.error({ err }, 'failed to close HTTP server');
      exitCode = 1;
    }
    try {
      await closeMongo();
    } catch (err) {
      app.log.error({ err }, 'failed to close MongoDB connection');
      exitCode = 1;
    }
    process.exit(exitCode);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
