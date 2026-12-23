import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import PDFDocument from 'pdfkit';
import { createApp } from '../src/server/app.js';
import { loadConfig } from '../src/server/config.js';
import { openDb } from '../src/server/db/index.js';
import { FileStorage } from '../src/server/storage.js';

export function makePdf(pages: string[][]): Promise<Buffer> {
  return new Promise((resolve) => {
    const doc = new PDFDocument({ autoFirstPage: false });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    for (const lines of pages) {
      doc.addPage();
      doc.fontSize(11);
      for (const l of lines) doc.text(l);
    }
    doc.end();
  });
}

export async function testApp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'infracheck-test-'));
  const db = await openDb({ databaseUrl: null, dataDir: null });
  const config = loadConfig({ DATA_DIR: dir, ALLOW_SIGNUP: 'true' });
  const app = createApp({ db, config, storage: new FileStorage(path.join(dir, 'files')) });
  return {
    app, db,
    client: () => client(app),
    close: async () => { await db.close(); fs.rmSync(dir, { recursive: true, force: true }); },
  };
}

export function client(app: ReturnType<typeof createApp>) {
  let cookie = '';
  let csrf = '';
  async function request(method: string, url: string, payload?: unknown, headers: Record<string, string> = {}) {
    const h: Record<string, string> = { ...headers };
    if (cookie) h.cookie = cookie;
    if (csrf && h['x-csrf-token'] === undefined) h['x-csrf-token'] = csrf;
    let body: BodyInit | undefined;
    if (payload instanceof FormData) body = payload;
    else if (payload !== undefined) {
      h['content-type'] = 'application/json';
      body = JSON.stringify(payload);
    }
    const res = await app.request(url, { method, headers: h, body });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0]!;
    const type = res.headers.get('content-type') ?? '';
    const data = type.includes('json') ? await res.json() : new Uint8Array(await res.arrayBuffer());
    return { status: res.status, data: data as any, headers: res.headers };
  }
  const self = {
    request,
    get: (url: string) => request('GET', url),
    post: (url: string, payload?: unknown) => request('POST', url, payload ?? {}),
    patch: (url: string, payload: unknown) => request('PATCH', url, payload),
    async refresh() {
      const me = await request('GET', '/api/auth/me');
      csrf = me.data.csrf;
      return me.data;
    },
    async signup(email: string, orgName: string) {
      const res = await self.post('/api/auth/signup', { orgName, orgKind: 'hospital', name: 'Pessoa Teste', email, password: 'senha-de-teste-123' });
      if (res.status !== 201) throw new Error(JSON.stringify(res.data));
      await self.refresh();
    },
    async upload(fields: Record<string, string>, bytes: Uint8Array, filename: string) {
      const form = new FormData();
      for (const [k, v] of Object.entries(fields)) form.set(k, v);
      form.set('file', new File([new Uint8Array(bytes)], filename));
      return request('POST', '/api/documents', form);
    },
  };
  return self;
}
export type Client = ReturnType<typeof client>;

/** Cria unidade > setor > sala e devolve o id da sala. */
export async function makeRoom(c: Client) {
  const facility = (await c.post('/api/locations', { kind: 'facility', name: 'Hospital Fictício', parentId: null })).data.id;
  const department = (await c.post('/api/locations', { kind: 'department', name: 'CME', parentId: facility })).data.id;
  return (await c.post('/api/locations', { kind: 'room', name: 'Sala 1', parentId: department })).data.id as string;
}
