import { MongoClient, Db } from 'mongodb';
import { config } from '../config/index.js';

const client = new MongoClient(config.mongoUri);
let db: Db;

export async function connectMongo(): Promise<Db> {
  await client.connect();
  db = client.db(config.mongoDb);
  console.log(`[mongo] connected: ${config.mongoDb}`);
  return db;
}

export function getDb(): Db {
  if (!db) throw new Error('Mongo not connected');
  return db;
}

export async function closeMongo(): Promise<void> {
  await client.close();
}
