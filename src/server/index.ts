import path from 'node:path';
import { serve } from '@hono/node-server';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { openDb } from './db/index.js';
import { FileStorage } from './storage.js';

const config = loadConfig();
const db = await openDb({ databaseUrl: config.databaseUrl, dataDir: config.dataDir });
const app = createApp({ db, config, storage: new FileStorage(path.join(config.dataDir, 'files')) });

const server = serve({ fetch: app.fetch, port: config.port, hostname: config.host }, (info) => {
  console.log(`InfraCheck em http://${config.host}:${info.port} — banco: ${config.databaseUrl ? 'PostgreSQL' : 'PGlite (embutido)'} — IA: ${config.aiProviders.map((p) => `${p.id} (${p.model})`).join(', ') || 'não configurada'} — OCR: ${config.ocr.engine}`);
});

let closing = false;
async function shutdown() {
  if (closing) return;
  closing = true;
  server.close();
  await db.close();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
