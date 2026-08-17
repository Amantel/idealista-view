import { MongoClient } from 'mongodb';
import { loadConfig } from './config.js';

let client;

export async function getDb() {
  if (!client) {
    const cfg = loadConfig();
    client = new MongoClient(cfg.mongo.url);
    await client.connect();
    const db = client.db(cfg.mongo.db);
    await ensureIndexes(db);
    return db;
  }
  return client.db(loadConfig().mongo.db);
}

async function ensureIndexes(db) {
  await db.collection('stops').createIndex({ loc: '2dsphere' });
  await db.collection('stops').createIndex({ stopId: 1 }, { unique: true });
  await db.collection('stop_college_times').createIndex({ stopId: 1 }, { unique: true });
  await db.collection('listings').createIndex({ idealistaId: 1 }, { unique: true });
  await db.collection('listings').createIndex({ loc: '2dsphere' });
  await db.collection('searches').createIndex({ key: 1 }, { unique: true });
}

export async function closeMongo() {
  if (client) await client.close();
  client = undefined;
}
