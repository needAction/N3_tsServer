import { config } from './config/index.js';
import { connectMongo, closeMongo } from './db/mongo.js';
import { buildServer } from './http/server.js';
import { setStartedRoomStore } from './matchmaking/rooms.js';
import { ensureStartedRoomIndexes, mongoStartedRoomStore, restoreStartedRooms } from './matchmaking/startedRooms.js';

async function main() {
  await connectMongo();

  // 시작된 방: 저장소 연결 후, 재시작 전에 진행 중이던 방을 되살린다 (docs/DEPLOYMENT.md 3.1)
  setStartedRoomStore(mongoStartedRoomStore());
  await ensureStartedRoomIndexes();
  const restored = await restoreStartedRooms();

  const app = buildServer();
  await app.listen({ host: '0.0.0.0', port: config.port });
  app.log.info(`restored ${restored} started room(s)`);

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
      await app.close();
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
