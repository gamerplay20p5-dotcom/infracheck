import fs from 'node:fs/promises';
import path from 'node:path';

/** Armazenamento de originais, separado por instituição. Trocar por S3/Blob em produção escalada. */
export class FileStorage {
  constructor(private readonly root: string) {}

  private file(orgId: string, id: string) {
    const uuid = /^[0-9a-f-]{36}$/i;
    if (!uuid.test(orgId) || !uuid.test(id)) throw new Error('identificador inválido');
    return path.join(this.root, orgId, id);
  }

  async put(orgId: string, id: string, bytes: Uint8Array) {
    const file = this.file(orgId, id);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, bytes, { flag: 'wx' });
  }

  get(orgId: string, id: string) {
    return fs.readFile(this.file(orgId, id));
  }

  async remove(orgId: string, id: string) {
    await fs.rm(this.file(orgId, id), { force: true });
  }
}
