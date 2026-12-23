/** Cópia e restauração do banco embutido e dos originais. Para PostgreSQL, use pg_dump + cópia de DATA_DIR/files. */
import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { acquireLock } from './db/lock.js';

export async function backup(dataDir: string, outDir: string): Promise<string> {
  const source = path.join(dataDir, 'pg');
  if (!fs.existsSync(source)) throw new Error(`Não há banco em ${source}.`);
  const release = acquireLock(dataDir);
  try {
    const target = path.join(outDir, new Date().toISOString().replace(/[:.]/g, '-'));
    fs.mkdirSync(target, { recursive: true });
    const db = new PGlite(source);
    await db.waitReady;
    const dump = await db.dumpDataDir('gzip');
    await db.close();
    fs.writeFileSync(path.join(target, 'banco.tar.gz'), Buffer.from(await dump.arrayBuffer()));
    const files = path.join(dataDir, 'files');
    if (fs.existsSync(files)) fs.cpSync(files, path.join(target, 'files'), { recursive: true });
    return target;
  } finally {
    release();
  }
}

export async function restore(backupDir: string, dataDir: string): Promise<void> {
  const target = path.join(dataDir, 'pg');
  if (fs.existsSync(target)) throw new Error(`Já existe um banco em ${target}. Restaure em um DATA_DIR vazio.`);
  const release = acquireLock(dataDir);
  try {
    const dump = new Blob([fs.readFileSync(path.join(backupDir, 'banco.tar.gz'))], { type: 'application/x-gzip' });
    const db = new PGlite(target, { loadDataDir: dump });
    await db.waitReady;
    await db.close();
    const files = path.join(backupDir, 'files');
    if (fs.existsSync(files)) fs.cpSync(files, path.join(dataDir, 'files'), { recursive: true });
  } finally {
    release();
  }
}
