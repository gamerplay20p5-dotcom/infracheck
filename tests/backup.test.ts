import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { backup, restore } from '../src/server/backup.js';
import { openDb } from '../src/server/db/index.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'infracheck-bkp-'));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

describe('backup', () => {
  it('restaura banco e arquivos em um diretório vazio', async () => {
    const source = path.join(root, 'origem');
    const db = await openDb({ databaseUrl: null, dataDir: source });
    await db.owner((tx) => tx.query(`INSERT INTO organizations (name, kind) VALUES ('Instituição do backup', 'hospital')`));
    await db.close();
    fs.mkdirSync(path.join(source, 'files'), { recursive: true });
    fs.writeFileSync(path.join(source, 'files', 'original.txt'), 'conteúdo');

    const copy = await backup(source, path.join(root, 'backups'));
    const target = path.join(root, 'destino');
    await restore(copy, target);
    expect(fs.readFileSync(path.join(target, 'files', 'original.txt'), 'utf8')).toBe('conteúdo');
    const restored = await openDb({ databaseUrl: null, dataDir: target });
    const rows = await restored.owner((tx) => tx.query<{ name: string }>('SELECT name FROM organizations'));
    await restored.close();
    expect(rows).toEqual([{ name: 'Instituição do backup' }]);
    await expect(restore(copy, target)).rejects.toThrow(/Já existe/);
  });
});
