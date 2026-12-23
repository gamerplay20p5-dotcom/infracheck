import fs from 'node:fs';
import path from 'node:path';
import { PGlite, types } from '@electric-sql/pglite';
import pg from 'pg';
import { acquireLock } from './lock.js';
import { MIGRATIONS } from './migrations.js';

export interface Tx {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  one<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T | null>;
  exec(sql: string): Promise<void>;
}

export interface Db {
  /** Conexão dona do esquema. Use apenas em autenticação, migração e manutenção. */
  owner<T>(fn: (tx: Tx) => Promise<T>): Promise<T>;
  /** Transação restrita a uma instituição, sob RLS. */
  org<T>(orgId: string, fn: (tx: Tx) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

type RawQuery = (sql: string, params?: unknown[]) => Promise<unknown[]>;

function wrap(query: RawQuery, exec: (sql: string) => Promise<unknown>): Tx {
  return {
    query: <T>(sql: string, params?: unknown[]) => query(sql, params) as Promise<T[]>,
    one: async <T>(sql: string, params?: unknown[]) => ((await query(sql, params))[0] as T | undefined) ?? null,
    exec: async (sql) => void (await exec(sql)),
  };
}

async function restrict(tx: Tx, orgId: string) {
  await tx.exec('SET LOCAL ROLE infracheck_app');
  await tx.query(`SELECT set_config('app.org_id', $1, true)`, [orgId]);
}

async function pglite(dataDir: string | null): Promise<Db> {
  const release = dataDir ? acquireLock(path.dirname(dataDir)) : () => {};
  if (dataDir) fs.mkdirSync(dataDir, { recursive: true });
  // Datas permanecem como texto AAAA-MM-DD; contagens e valores como número.
  const parsers = { [types.DATE]: (v: string) => v, [types.INT8]: (v: string) => Number(v), [types.NUMERIC]: (v: string) => Number(v) };
  const db = dataDir ? new PGlite(dataDir, { parsers }) : new PGlite({ parsers });
  await db.waitReady;
  const run = <T>(fn: (tx: Tx) => Promise<T>) =>
    db.transaction(async (t) => fn(wrap(async (s, p) => (await t.query(s, p as never[])).rows, (s) => t.exec(s)))) as Promise<T>;
  return {
    owner: run,
    org: (orgId, fn) => run(async (tx) => { await restrict(tx, orgId); return fn(tx); }),
    close: async () => { await db.close(); release(); },
  };
}

async function postgres(url: string): Promise<Db> {
  pg.types.setTypeParser(pg.types.builtins.DATE, (v) => v);
  pg.types.setTypeParser(pg.types.builtins.INT8, Number);
  pg.types.setTypeParser(pg.types.builtins.NUMERIC, Number);
  const pool = new pg.Pool({ connectionString: url, max: 10 });
  const run = async <T>(fn: (tx: Tx) => Promise<T>): Promise<T> => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(wrap(async (s, p) => (await client.query(s, p as unknown[])).rows, (s) => client.query(s)));
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  };
  return {
    owner: run,
    org: (orgId, fn) => run(async (tx) => { await restrict(tx, orgId); return fn(tx); }),
    close: () => pool.end(),
  };
}

interface CatalogEntry { id: string; categoria: string; tipo: string; prioridade: string; titulo: string; url: string; uso: string }

async function migrate(db: Db) {
  await db.owner(async (tx) => {
    await tx.exec('CREATE TABLE IF NOT EXISTS schema_migrations (id text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
    const applied = new Set((await tx.query<{ id: string }>('SELECT id FROM schema_migrations')).map((r) => r.id));
    for (const m of MIGRATIONS) {
      if (applied.has(m.id)) continue;
      await tx.exec(m.sql);
      await tx.query('INSERT INTO schema_migrations (id) VALUES ($1)', [m.id]);
    }
    await tx.exec(`UPDATE ocr_runs SET status = 'failed', message = 'Interrompido por reinício do servidor.' WHERE status = 'running'`);
    // Trabalhos interrompidos por reinício não ficam eternamente "em execução".
    await tx.exec(`UPDATE extraction_jobs SET status = 'failed', finished_at = now(),
      messages = '["Interrompido por reinício do servidor. Execute novamente."]' WHERE status = 'running'`);
  });
}

async function loadReferences(db: Db) {
  const file = path.resolve('seed/referencias.json');
  if (!fs.existsSync(file)) return;
  const { referencias } = JSON.parse(fs.readFileSync(file, 'utf8')) as { referencias: CatalogEntry[] };
  await db.owner(async (tx) => {
    const count = await tx.one<{ n: number }>('SELECT count(*)::int AS n FROM reference_sources');
    if (count && count.n > 0) return;
    for (const r of referencias) {
      await tx.query(
        'INSERT INTO reference_sources (id, category, type, priority, title, url, purpose) VALUES ($1,$2,$3,$4,$5,$6,$7)',
        [r.id, r.categoria, r.tipo, r.prioridade, r.titulo, r.url, r.uso],
      );
    }
  });
}

export async function openDb(options: { databaseUrl: string | null; dataDir: string | null }): Promise<Db> {
  const db = options.databaseUrl
    ? await postgres(options.databaseUrl)
    : await pglite(options.dataDir ? path.join(options.dataDir, 'pg') : null);
  await migrate(db);
  await loadReferences(db);
  return db;
}
