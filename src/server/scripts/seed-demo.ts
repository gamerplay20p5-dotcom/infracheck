/**
 * Cria uma instituição de demonstração com dados INTEIRAMENTE FICTÍCIOS, pelo mesmo caminho
 * da API. Nada aqui é especificação real de equipamento. Execute com o servidor parado.
 */
import path from 'node:path';
import PDFDocument from 'pdfkit';
import { createApp } from '../app.js';
import { newToken } from '../auth.js';
import { loadConfig } from '../config.js';
import { openDb } from '../db/index.js';
import { FileStorage } from '../storage.js';

const config = loadConfig();
if (config.production) throw new Error('Não execute a demonstração em produção.');
const db = await openDb({ databaseUrl: config.databaseUrl, dataDir: config.dataDir });
const app = createApp({ db, config: { ...config, allowSignup: true }, storage: new FileStorage(path.join(config.dataDir, 'files')) });

let cookie = '';
let csrf = '';
async function call(method: string, url: string, payload?: unknown): Promise<any> {
  const headers: Record<string, string> = { cookie, 'x-csrf-token': csrf };
  let body: RequestInit['body'];
  if (payload instanceof FormData) body = payload;
  else if (method !== 'GET') {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(payload ?? {});
  }
  const res = await app.request(url, { method, headers, body });
  const set = res.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0]!;
  const data = await res.json();
  if (!res.ok) throw new Error(`${method} ${url}: ${(data as { error: string }).error}`);
  return data;
}

function manual(): Promise<Buffer> {
  return new Promise((resolve) => {
    const doc = new PDFDocument();
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.fontSize(14).text('DOCUMENTO FICTÍCIO PARA DEMONSTRAÇÃO').moveDown();
    doc.fontSize(11)
      .text('Não descreve equipamento real. Não use como especificação.').moveDown()
      .text('Alimentação elétrica: tensão de 380 V, trifásica.')
      .text('Frequência da rede: 60 Hz.')
      .text('O local requer ponto de drenagem exclusivo.')
      .text('Temperatura suportada pela drenagem: mínimo de 90 °C.')
      .text('Espaço livre mínimo necessário: largura de 1200 mm.')
      .text('Profundidade mínima necessária do espaço: 1600 mm.')
      .text('É necessário ponto de água dedicado.');
    doc.end();
  });
}

const email = `demo-${Date.now()}@infracheck.local`;
const password = newToken().slice(0, 16);
await call('POST', '/api/auth/signup', { orgName: 'Hospital Demonstração (dados fictícios)', orgKind: 'hospital', name: 'Pessoa Demonstração', email, password });
csrf = (await call('GET', '/api/auth/me')).csrf;
await call('PATCH', '/api/profile', { name: 'Pessoa Demonstração', registration: 'Registro fictício' });

const facility = (await call('POST', '/api/locations', { kind: 'facility', name: 'Unidade Fictícia Central' })).id;
const department = (await call('POST', '/api/locations', { kind: 'department', name: 'Centro de material', parentId: facility })).id;
const room = (await call('POST', '/api/locations', { kind: 'room', name: 'Sala de esterilização 1', parentId: department })).id;
const model = (await call('POST', '/api/models', { family: 'autoclave', manufacturer: 'Fabricante Fictício', model: 'DEMO-300', variant: 'DEMO-A' })).id;

const form = new FormData();
form.set('kind', 'manual');
form.set('title', 'Manual fictício DEMO-300');
form.set('versionLabel', 'demonstração');
form.set('modelId', model);
form.set('file', new File([new Uint8Array(await manual())], 'manual-ficticio.pdf'));
const document = (await call('POST', '/api/documents', form)).id;
await call('POST', `/api/models/${model}/extract`, { documentId: document, provider: 'padrao' });
const { requirements } = await call('GET', `/api/models/${model}`);
for (const r of requirements) {
  await call('POST', `/api/requirements/${r.id}/review`, { decision: 'approve', criticality: 'critica', checkedOriginal: true });
}

const observations: [string, unknown, string | null, string][] = [
  ['energia.tensao', 220, 'V', 'medicao'],
  ['energia.fases', 'trifasico', null, 'projeto'],
  ['drenagem.ponto', true, null, 'inspecao_visual'],
  ['espaco.largura_livre', 1350, 'mm', 'medicao'],
  ['espaco.profundidade_livre', 1450, 'mm', 'medicao'],
];
for (const [attributeKey, value, unit, method] of observations) {
  const { id } = await call('POST', `/api/rooms/${room}/observations`, { attributeKey, value, unit, method, observedAt: new Date().toLocaleDateString('en-CA') });
  await call('POST', `/api/observations/${id}/verify`);
}
const request = (await call('POST', '/api/requests', {
  title: 'Autoclave para o centro de material (fictício)', modelId: model, roomId: room, quantity: 1, unitPrice: 280000,
})).id;
await call('POST', `/api/requests/${request}/evaluate`);
await db.close();
console.log(`Demonstração criada.\n  E-mail: ${email}\n  Senha:  ${password}\nInicie o servidor e entre com essas credenciais.`);
