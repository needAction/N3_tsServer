import { config } from './config/index.js';
import { connectMongo, closeMongo } from './db/mongo.js';
import { buildServer } from './http/server.js';

async function main() {
  await connectMongo();

  const app = buildServer();
  await app.listen({ host: '0.0.0.0', port: config.port });

  const shutdown = async (signal: string) => {
    app.log.info(`${signal} received, shutting down`);
    await app.close();
    await closeMongo();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
