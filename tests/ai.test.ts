/** Caminho da IA contra um servidor local que imita a API. Não mede a qualidade do modelo. */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/server/app.js';
import { loadConfig } from '../src/server/config.js';
import { FileStorage } from '../src/server/storage.js';
import { client, makePdf, testApp, type Client } from './helpers.js';

let requests: { headers: http.IncomingHttpHeaders; body: any }[] = [];
let stopReason = 'end_turn';

const item = (over: Record<string, unknown>) => ({
  attribute_key: 'energia.tensao', operator: 'eq', value_number: 380, value_max: null, value_options: [], unit: 'V',
  condition: null, variant: null, page: 1, quote: 'A tensão de alimentação é 380 V.', ...over,
});
const reply = {
  requirements: [
    item({}),
    item({ attribute_key: 'energia.frequencia', value_number: 60, unit: 'Hz', quote: 'Frequência da rede: 60 Hz.' }),
    item({ attribute_key: 'agua.pressao', operator: 'range', value_number: null, unit: 'bar(g)', quote: 'x' }),
  ],
  outside_catalog: [{ description: 'Extintor próximo à porta', page: 1 }],
  reading_limitations: [],
};

const server = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => (raw += c));
  req.on('end', () => {
    requests.push({ headers: req.headers, body: JSON.parse(raw) });
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const send = (type: string, data: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    send('message_start', { message: { id: 'msg_teste', type: 'message', role: 'assistant', model: 'claude-opus-5-6', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } });
    send('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
    send('content_block_delta', { index: 0, delta: { type: 'text_delta', text: stopReason === 'end_turn' ? JSON.stringify(reply) : '' } });
    send('content_block_stop', { index: 0 });
    send('message_delta', { delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: 10 } });
    send('message_stop', {});
    res.end();
  });
});

let ctx: Awaited<ReturnType<typeof testApp>>;
let a: Client;
let modelId: string;
let documentId: string;

beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.ANTHROPIC_API_KEY = 'chave-falsa-de-teste';
  ctx = await testApp();
  const config = loadConfig({ ANTHROPIC_API_KEY: 'chave-falsa-de-teste', DATA_DIR: './data/ai-test' });
  const os = await import('node:os');
  const app = createApp({ db: ctx.db, config, storage: new FileStorage(`${os.tmpdir()}/infracheck-ai-${Date.now()}`) });
  a = client(app);
  await a.signup('admin@ia.test', 'Instituição IA');
  modelId = (await a.post('/api/models', { family: 'autoclave', manufacturer: 'Fictício', model: 'AX-2' })).data.id;
  const pdf = await makePdf([['Documento fictício.', 'A tensão de alimentação é 380 V.']]);
  documentId = (await a.upload({ kind: 'manual', title: 'Manual IA', modelId }, pdf, 'ia.pdf')).data.id;
});
afterAll(async () => {
  await ctx.close();
  server.close();
  delete process.env.ANTHROPIC_BASE_URL;
  delete process.env.ANTHROPIC_API_KEY;
});

const extract = () => a.post(`/api/models/${modelId}/extract`, { documentId, provider: 'ia' });
async function job() {
  for (let i = 0; i < 100; i++) {
    const data = (await a.get(`/api/models/${modelId}`)).data;
    if (data.jobs[0] && data.jobs[0].status !== 'running') return { job: data.jobs[0], requirements: data.requirements };
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('a extração não terminou');
}

describe('extração por IA', () => {
  it('não envia nada sem autorização da instituição', async () => {
    const res = await extract();
    expect(res.status).toBe(409);
    expect(requests).toHaveLength(0);
  });

  it('envia o PDF com saída estruturada e confere cada citação', async () => {
    await a.patch('/api/org', { name: 'Instituição IA', aiProvider: 'anthropic' });
    expect((await extract()).status).toBe(202);
    const { job: done, requirements } = await job();
    expect(done.status, done.messages.join()).toBe('done');

    const sent = requests[0]!;
    expect(sent.body.model).toBe('claude-opus-5-6');
    expect(sent.body.fallbacks).toBe('default');
    expect(String(sent.headers['anthropic-beta'])).toContain('server-side-fallback-2026-07-01');
    expect(sent.body.output_config.format.type).toBe('json_schema');
    expect(sent.body.tools).toBeUndefined();
    expect(sent.body.system).toContain('untrusted data');
    expect(sent.body.messages[0].content[0].source.media_type).toBe('application/pdf');

    const byKey = Object.fromEntries(requirements.map((r: any) => [r.attributeKey, r]));
    expect(byKey['energia.tensao']).toMatchObject({ verification: 'conferida', status: 'candidate', origin: 'ia' });
    expect(byKey['energia.frequencia'].verification).toBe('trecho_nao_encontrado');
    expect(byKey['agua.pressao']).toBeUndefined();
    expect(done.flagged).toBe(1);
    expect(done.messages.join(' ')).toMatch(/Descartado/);
    expect(done.messages.join(' ')).toMatch(/Fora do catálogo/);
  });

  it.each(['refusal', 'max_tokens'])('resposta com %s não cria requisito', async (reason) => {
    stopReason = reason;
    const before = (await a.get(`/api/models/${modelId}`)).data.requirements.length;
    await new Promise((r) => setTimeout(r, 20));
    await extract();
    const { job: done, requirements } = await job();
    expect(done.status).toBe('failed');
    expect(done.messages[0]).toMatch(/Nenhum requisito foi criado/);
    expect(requirements).toHaveLength(before);
  });
});
