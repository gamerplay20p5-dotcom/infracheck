/** Provedores de IA e OCR contra servidores locais falsos. Não mede a qualidade de nenhum modelo. */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import { createCanvas } from '@napi-rs/canvas';
import PDFDocument from 'pdfkit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/server/app.js';
import { loadConfig } from '../src/server/config.js';
import { chunks } from '../src/server/extraction/providers/local.js';
import { FileStorage } from '../src/server/storage.js';
import { client, makePdf, testApp, type Client } from './helpers.js';

const reply = JSON.stringify({
  requirements: [{
    attribute_key: 'energia.tensao', operator: 'eq', value_number: 380, value_max: null, value_options: [], unit: 'V',
    condition: null, variant: null, page: 1, quote: 'A tensão de alimentação é 380 V.',
  }],
  outside_catalog: [], reading_limitations: [],
});

let calls: { url: string; headers: http.IncomingHttpHeaders; body: any }[] = [];
let mode: 'ok' | 'refusal' | 'truncated' | 'garbage' | 'error' = 'ok';
const content = () => (mode === 'garbage' ? 'não é JSON' : reply);

const server = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => (raw += c));
  req.on('end', () => {
    calls.push({ url: req.url!, headers: req.headers, body: JSON.parse(raw) });
    if (mode === 'error') return res.writeHead(401).end('{"error":"segredo interno do provedor"}');
    let out: unknown;
    if (req.url === '/v1/responses') {
      out = {
        status: mode === 'truncated' ? 'incomplete' : 'completed',
        output: [{ type: 'message', content: [mode === 'refusal' ? { type: 'refusal', refusal: 'não' } : { type: 'output_text', text: content() }] }],
      };
    } else if (req.url!.startsWith('/v1beta/')) {
      out = mode === 'refusal' ? { promptFeedback: { blockReason: 'SAFETY' } }
        : { candidates: [{ finishReason: mode === 'truncated' ? 'MAX_TOKENS' : 'STOP', content: { parts: [{ text: content() }] } }] };
    } else {
      out = { choices: [{ finish_reason: mode === 'truncated' ? 'length' : mode === 'refusal' ? 'content_filter' : 'stop', message: { content: content() } }] };
    }
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(out));
  });
});

let ctx: Awaited<ReturnType<typeof testApp>>;
let a: Client;
let modelId: string;
let documentId: string;

beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  ctx = await testApp();
  const config = loadConfig({
    OPENAI_API_KEY: 'k-openai', OPENAI_MODEL: 'modelo-o', OPENAI_BASE_URL: url,
    GEMINI_API_KEY: 'k-gemini', GEMINI_MODEL: 'modelo-g', GEMINI_BASE_URL: url,
    LOCAL_AI_BASE_URL: `${url}/v1`, LOCAL_AI_MODEL: 'modelo-l',
  });
  a = client(createApp({ db: ctx.db, config, storage: new FileStorage(`${os.tmpdir()}/infracheck-prov-${Date.now()}`) }));
  await a.signup('admin@prov.test', 'Instituição provedores');
  modelId = (await a.post('/api/models', { family: 'autoclave', manufacturer: 'Fictício', model: 'AX-3' })).data.id;
  const pdf = await makePdf([['Documento fictício.', 'A tensão de alimentação é 380 V.']]);
  documentId = (await a.upload({ kind: 'manual', title: 'Manual', modelId }, pdf, 'p.pdf')).data.id;
});
afterAll(async () => {
  await ctx.close();
  server.close();
});

const authorize = (aiProvider: string | null) => a.patch('/api/org', { name: 'Instituição provedores', aiProvider });
const detail = async () => (await a.get(`/api/models/${modelId}`)).data;
async function wait<T>(read: () => Promise<T | null>): Promise<T> {
  for (let i = 0; i < 600; i++) {
    const value = await read();
    if (value) return value;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('não terminou');
}
async function extract(id = documentId) {
  await new Promise((r) => setTimeout(r, 20));
  const res = await a.post(`/api/models/${modelId}/extract`, { documentId: id, provider: 'ia' });
  expect(res.status, JSON.stringify(res.data)).toBe(202);
  return wait(async () => (await detail()).jobs.find((j: any) => j.id === res.data.jobId && j.status !== 'running') ?? null) as Promise<any>;
}

describe('provedores', () => {
  it('expõe destino e modelo, nunca as chaves', async () => {
    const me = (await a.get('/api/auth/me')).data;
    expect(me.ai.providers.map((p: any) => p.id)).toEqual(['openai', 'gemini', 'local']);
    expect(JSON.stringify(me)).not.toMatch(/k-openai|k-gemini/);
  });

  it('sem escolha da instituição, nada é enviado; provedor não configurado é recusado', async () => {
    expect((await a.post(`/api/models/${modelId}/extract`, { documentId, provider: 'ia' })).status).toBe(409);
    expect((await authorize('anthropic')).status).toBe(409);
    expect(calls).toHaveLength(0);
  });

  it.each([
    ['openai', '/v1/responses'],
    ['gemini', '/v1beta/models/modelo-g:generateContent'],
    ['local', '/v1/chat/completions'],
  ])('%s: envia só ao provedor escolhido e confere a citação', async (provider, path) => {
    await authorize(provider);
    mode = 'ok';
    calls = [];
    const job = await extract();
    expect(job.status, job.messages.join()).toBe('done');
    expect(calls.map((c) => c.url)).toEqual([path]);
    const { body, headers } = calls[0]!;
    if (provider === 'openai') {
      expect(headers.authorization).toBe('Bearer k-openai');
      expect(body).toMatchObject({ model: 'modelo-o', store: false, text: { format: { type: 'json_schema', strict: true } } });
      expect(body.input[0].content[0].file_data).toMatch(/^data:application\/pdf;base64,/);
      expect(body.text.format.schema.additionalProperties).toBe(false);
    } else if (provider === 'gemini') {
      expect(headers['x-goog-api-key']).toBe('k-gemini');
      expect(body.contents[0].parts[0].inline_data.mime_type).toBe('application/pdf');
      expect(body.generationConfig.responseFormat.text.schema.type).toBe('object');
    } else {
      expect(headers.authorization).toBeUndefined();
      expect(body.messages[1].content).toContain('=== Página 1 ===');
    }
    const requirement = (await detail()).requirements.find((r: any) => r.attributeKey === 'energia.tensao');
    expect(requirement).toMatchObject({ value: 380, verification: 'conferida', status: 'candidate', origin: 'ia' });
  });

  it.each(['openai', 'gemini', 'local'])('%s: recusa, truncamento, JSON inválido e erro não criam requisito', async (provider) => {
    await authorize(provider);
    const before = (await detail()).requirements.length;
    for (const m of ['refusal', 'truncated', 'garbage', 'error'] as const) {
      mode = m;
      calls = [];
      const job = await extract();
      expect(job.status, m).toBe('failed');
      expect(job.messages[0]).toMatch(/Nenhum requisito foi criado/);
      expect(job.messages[0]).not.toMatch(/segredo/);
      expect(calls).toHaveLength(1);
    }
    expect((await detail()).requirements).toHaveLength(before);
  });

  it('modelo local recebe documentos longos em blocos, sem cortar página', () => {
    expect(chunks(['a'.repeat(6), 'b'.repeat(6), 'c'], 10).map((c) => [c.offset, c.pages.length])).toEqual([[0, 1], [1, 2]]);
    expect(() => chunks(['a'.repeat(11)], 10)).toThrow(/excede/);
  });

  it('OCR lê PDF digitalizado, e o texto lido nunca conta como conferido', async () => {
    const canvas = createCanvas(1240, 500);
    const g = canvas.getContext('2d');
    g.fillStyle = '#fff';
    g.fillRect(0, 0, 1240, 500);
    g.fillStyle = '#000';
    g.font = '44px Arial';
    g.fillText('Documento digitalizado ficticio.', 60, 120);
    g.fillText('Tensão de alimentação: 380 V.', 60, 220);
    const scanned = await new Promise<Buffer>((resolve) => {
      const doc = new PDFDocument({ size: [620, 250], margin: 0 });
      const parts: Buffer[] = [];
      doc.on('data', (c: Buffer) => parts.push(c));
      doc.on('end', () => resolve(Buffer.concat(parts)));
      doc.image(canvas.toBuffer('image/png'), 0, 0, { width: 620 });
      doc.end();
    });
    const up = await a.upload({ kind: 'manual', title: 'Digitalizado', modelId }, scanned, 's.pdf');
    expect(up.data.textStatus).toBe('none');
    const local = () => a.post(`/api/models/${modelId}/extract`, { documentId: up.data.id, provider: 'padrao' });
    expect((await local()).status).toBe(409);

    expect((await a.post(`/api/documents/${up.data.id}/ocr`)).status).toBe(202);
    const doc: any = await wait(async () => (await detail()).documents.find((d: any) => d.id === up.data.id && d.ocrStatus !== 'running') ?? null);
    expect(doc.ocrStatus, doc.ocrMessage).toBe('done');
    const page = (await a.get(`/api/documents/${up.data.id}/pages/1`)).data;
    expect(page.ocr).toBe(true);
    expect(page.content).toMatch(/380 V/);

    expect((await local()).status).toBe(202);
    const read = (await detail()).requirements.find((r: any) => r.documentId === up.data.id);
    expect(read).toMatchObject({ value: 380, verification: 'lido_ocr' });
    const approve = await a.post(`/api/requirements/${read.id}/review`, { decision: 'approve', criticality: 'critica' });
    expect(approve.status).toBeGreaterThanOrEqual(400);
  }, 120_000);
});
