import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import { sha256 } from '../auth.js';
import type { Tx } from '../db/index.js';
import { extractWithProvider } from '../extraction/providers/index.js';
import { ocrPages } from '../extraction/ocr.js';
import type { AiProvider } from '../config.js';
import { detectMime, looksLikeInjection, MAX_UPLOAD, readText, type Mime } from '../extraction/files.js';
import { extractByPattern } from '../extraction/pattern.js';
import type { Candidate, Extraction } from '../extraction/types.js';
import { verifyClaim, type Verification } from '../extraction/verify.js';
import { audit, authorize, body, HttpError, idParam, notFound, optionalDate, optionalId, optionalText, parse, scoped, text, type Deps, type Env, type Session } from '../http.js';
import { attribute, CHECKLISTS, FAMILIES, OPERATORS, type Attribute, type Family, type Operator } from '../../shared/catalog.js';
import { CRITICALITY, DOCUMENT_KINDS, type Criticality, type DocumentKind } from '../../shared/labels.js';
import { isUnit } from '../../shared/units.js';

const modelSchema = z.object({
  family: z.enum(Object.keys(FAMILIES) as [Family, ...Family[]]),
  manufacturer: text(),
  model: text(),
  variant: optionalText(120),
  notes: optionalText(),
});

const requirementSchema = z.object({
  attributeKey: z.string(),
  operator: z.enum(Object.keys(OPERATORS) as [Operator, ...Operator[]]),
  value: z.union([z.number(), z.boolean(), z.array(z.string().max(60)).max(10)]).nullish().transform((v) => v ?? null),
  valueMax: z.number().nullish().transform((v) => v ?? null),
  unit: optionalText(30),
  tolerancePct: z.number().min(0).max(100).nullish().transform((v) => v ?? null),
  condition: optionalText(500),
  variant: optionalText(120),
  documentId: optionalId,
  page: z.number().int().positive().nullish().transform((v) => v ?? null),
  quote: optionalText(1000),
  justification: optionalText(1000),
  jurisdiction: optionalText(60),
});
type RequirementData = z.output<typeof requirementSchema>;

/** Devolve o motivo quando o requisito não é comparável; null quando é válido. */
export function requirementProblem(attr: Attribute, r: Pick<RequirementData, 'operator' | 'value' | 'valueMax' | 'unit'>): string | null {
  if (r.operator === 'nao_aplicavel') return null;
  if (attr.type === 'boolean') return r.operator === 'exige' ? null : 'Este item é do tipo "deve existir".';
  if (attr.type === 'enum') {
    return r.operator === 'in' && Array.isArray(r.value) && r.value.length > 0 && r.value.every((v) => attr.options!.includes(v))
      ? null : 'Escolha ao menos uma opção válida.';
  }
  if (!['gte', 'lte', 'eq', 'range'].includes(r.operator)) return 'Operador inválido para um valor numérico.';
  if (typeof r.value !== 'number' || !Number.isFinite(r.value)) return 'Informe o valor.';
  if (!r.unit || !isUnit(attr.unitFamily!, r.unit)) return 'Unidade ausente ou inválida.';
  if (r.operator === 'range' && (r.valueMax === null || r.valueMax < r.value)) return 'Informe o limite superior, maior que o inferior.';
  return null;
}

export const REQUIREMENT_SELECT = `
  SELECT r.id, r.equipment_model_id AS "modelId", r.attribute_key AS "attributeKey", r.operator, r.value, r.value_max AS "valueMax",
         r.unit, r.tolerance_pct AS "tolerancePct", r.condition, r.condition_resolved AS "conditionResolved", r.variant, r.criticality,
         r.jurisdiction, r.document_id AS "documentId", r.page, r.quote, r.justification, r.origin, r.verification, r.status, r.version,
         r.previous_id AS "previousId", r.created_at AS "createdAt", r.reviewed_at AS "reviewedAt", r.review_note AS "reviewNote",
         r.reviewer_registration AS "reviewerRegistration", d.title AS "documentTitle", d.version_label AS "versionLabel",
         u.name AS "createdByName", v.name AS "reviewedByName"
    FROM requirements r
    LEFT JOIN documents d ON d.id = r.document_id
    LEFT JOIN users u ON u.id = r.created_by
    LEFT JOIN users v ON v.id = r.reviewed_by`;

const DOCUMENT_SELECT = `
  SELECT d.id, d.kind, d.title, d.filename, d.mime, d.size_bytes AS size, d.sha256, d.version_label AS "versionLabel",
         d.document_date AS "documentDate", d.equipment_model_id AS "modelId", d.location_id AS "locationId", l.name AS "locationName",
         m.manufacturer || ' ' || m.model AS "modelName", d.page_count AS "pageCount", d.text_status AS "textStatus", o.status AS "ocrStatus", o.message AS "ocrMessage",
         d.injection_warning AS "injectionWarning", d.created_at AS "createdAt", u.name AS "uploadedBy"
    FROM documents d
    LEFT JOIN equipment_models m ON m.id = d.equipment_model_id
    LEFT JOIN locations l ON l.id = d.location_id
    LEFT JOIN ocr_runs o ON o.document_id = d.id
    LEFT JOIN users u ON u.id = d.uploaded_by`;

/** Camada de texto do arquivo; onde ela falta, o texto do OCR, marcado como tal. */
async function pagesOf(tx: Tx, documentId: string): Promise<{ pages: string[]; ocr: Set<number> }> {
  const select = (table: string) => tx.query<{ page: number; content: string }>(
    `SELECT page_no AS page, content FROM ${table} WHERE document_id = $1 ORDER BY page_no`, [documentId]);
  const pages: string[] = [];
  for (const r of await select('document_pages')) pages[r.page - 1] = r.content;
  const ocr = new Set<number>();
  for (const r of await select('ocr_pages')) {
    if ((pages[r.page - 1] ?? '').replace(/\s/g, '').length >= 20) continue;
    pages[r.page - 1] = r.content;
    ocr.add(r.page);
  }
  return { pages: Array.from(pages, (p) => p ?? ''), ocr };
}

async function insertRequirement(
  tx: Tx, s: Session, modelId: string, data: RequirementData,
  origin: 'manual' | 'ia' | 'padrao', verification: Verification, previous: { id: string; version: number } | null,
) {
  const row = await tx.one<{ id: string }>(
    `INSERT INTO requirements (org_id, equipment_model_id, attribute_key, operator, value, value_max, unit, tolerance_pct, condition,
       variant, document_id, page, quote, justification, jurisdiction, origin, verification, status, version, previous_id, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,'candidate',$18,$19,$20) RETURNING id`,
    [s.orgId, modelId, data.attributeKey, data.operator, JSON.stringify(data.value), data.valueMax, data.unit, data.tolerancePct,
      data.condition, data.variant, data.documentId, data.page, data.quote, data.justification, data.jurisdiction ?? 'BR',
      origin, verification, (previous?.version ?? 0) + 1, previous?.id ?? null, s.userId]);
  return row!.id;
}

/** Valida cada candidato extraído e grava, marcando o que não pôde ser conferido. */
async function storeExtraction(
  tx: Tx, s: Session, modelId: string, documentId: string, extraction: Extraction, read: { pages: string[]; ocr: Set<number> }, origin: 'ia' | 'padrao',
) {
  let saved = 0;
  let flagged = 0;
  const messages = [...extraction.messages];
  const existing = new Set((await tx.query<{ k: string }>(
    `SELECT concat_ws('|', attribute_key, operator, value::text, coalesce(value_max::text,''), coalesce(unit,''), coalesce(document_id::text,'')) AS k
       FROM requirements WHERE equipment_model_id = $1 AND status <> 'superseded'`, [modelId])).map((r) => r.k));

  for (const c of extraction.candidates as Candidate[]) {
    const attr = attribute(c.attributeKey);
    const data: RequirementData = {
      attributeKey: c.attributeKey, operator: c.operator, value: c.value, valueMax: c.valueMax,
      unit: attr?.type === 'number' ? c.unit : null, tolerancePct: null, condition: c.condition, variant: c.variant,
      documentId, page: c.page, quote: c.quote.slice(0, 1000), justification: null, jurisdiction: null,
    };
    const problem = attr ? requirementProblem(attr, data) : 'item fora do catálogo';
    if (problem || !attr) {
      messages.push(`Descartado (${attr?.label ?? c.attributeKey}, p. ${c.page}): ${problem} Trecho: "${c.quote.slice(0, 200)}"`);
      continue;
    }
    // jsonb::text usa espaço após vírgulas; reproduz o mesmo formato para detectar repetição.
    const json = Array.isArray(data.value) ? `[${data.value.map((v) => JSON.stringify(v)).join(', ')}]` : JSON.stringify(data.value);
    const key = [data.attributeKey, data.operator, json, data.valueMax ?? '', data.unit ?? '', documentId].join('|');
    if (existing.has(key)) continue;
    existing.add(key);
    const verification = verifyClaim(
      { quote: c.quote, page: c.page, value: typeof c.value === 'number' ? c.value : null, valueMax: c.valueMax, unit: data.unit },
      read.pages, attr, read.ocr);
    await insertRequirement(tx, s, modelId, data, origin, verification, null);
    saved++;
    if (verification !== 'conferida') flagged++;
  }
  return { saved, flagged, messages };
}

export function equipmentRoutes(deps: Deps) {
  const app = new Hono<Env>();

  app.get('/models', (c) => scoped(deps, c, async (tx) => c.json(await tx.query(
    `SELECT m.id, m.family, m.manufacturer, m.model, m.variant, m.notes,
            (SELECT count(*)::int FROM requirements r WHERE r.equipment_model_id = m.id AND r.status = 'approved') AS approved,
            (SELECT count(*)::int FROM requirements r WHERE r.equipment_model_id = m.id AND r.status = 'candidate') AS candidates
       FROM equipment_models m ORDER BY m.manufacturer, m.model`))));

  app.post('/models', async (c) => {
    authorize(c, 'equipment.write');
    const data = await body(c, modelSchema);
    return scoped(deps, c, async (tx, s) => {
      const row = await tx.one<{ id: string }>(
        'INSERT INTO equipment_models (org_id, family, manufacturer, model, variant, notes) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id',
        [s.orgId, data.family, data.manufacturer, data.model, data.variant, data.notes]);
      await audit(tx, s, 'criou', 'equipamento', row!.id, data);
      return c.json(row, 201);
    });
  });

  app.get('/models/:id', (c) => {
    const id = idParam(c);
    return scoped(deps, c, async (tx) => {
      const model = await tx.one<{ family: Family }>('SELECT id, family, manufacturer, model, variant, notes FROM equipment_models WHERE id = $1', [id]);
      if (!model) notFound();
      const requirements = await tx.query(`${REQUIREMENT_SELECT} WHERE r.equipment_model_id = $1 ORDER BY r.attribute_key, r.created_at DESC`, [id]);
      const documents = await tx.query(`${DOCUMENT_SELECT} WHERE d.equipment_model_id = $1 ORDER BY d.created_at DESC`, [id]);
      const jobs = await tx.query(
        `SELECT j.id, j.document_id AS "documentId", d.title AS "documentTitle", j.provider, j.model, j.status, j.candidates, j.flagged,
                j.messages, j.created_at AS "createdAt"
           FROM extraction_jobs j JOIN documents d ON d.id = j.document_id
          WHERE j.equipment_model_id = $1 ORDER BY j.created_at DESC LIMIT 10`, [id]);
      return c.json({ model, checklist: CHECKLISTS[model.family], requirements, documents, jobs });
    });
  });

  app.get('/documents', (c) => scoped(deps, c, async (tx) => c.json(await tx.query(`${DOCUMENT_SELECT} ORDER BY d.created_at DESC`))));

  app.post('/documents', bodyLimit({
    maxSize: MAX_UPLOAD + 200_000,
    onError: () => { throw new HttpError(413, 'Arquivo maior que 20 MB.'); },
  }), async (c) => {
    authorize(c, 'document.upload');
    const form = await c.req.parseBody().catch(() => { throw new HttpError(400, 'Envio inválido.'); });
    const file = form.file;
    if (!(file instanceof File) || file.size === 0) throw new HttpError(400, 'Selecione um arquivo.');
    if (file.size > MAX_UPLOAD) throw new HttpError(413, 'Arquivo maior que 20 MB.');
    const meta = parse(z.object({
      kind: z.enum(Object.keys(DOCUMENT_KINDS) as [DocumentKind, ...DocumentKind[]]),
      title: text(),
      versionLabel: optionalText(80),
      documentDate: optionalDate,
      modelId: z.union([z.guid(), z.literal('')]).optional().transform((v) => v || null),
      locationId: z.union([z.guid(), z.literal('')]).optional().transform((v) => v || null),
    }), Object.fromEntries(Object.entries(form).filter(([k]) => k !== 'file')));

    const bytes = new Uint8Array(await file.arrayBuffer());
    const mime = detectMime(bytes);
    const extracted = await readText(bytes, mime);
    const id = crypto.randomUUID();
    const session = c.get('session');
    await deps.storage.put(session.orgId, id, bytes);
    try {
      await scoped(deps, c, async (tx, s) => {
        await tx.query(
          `INSERT INTO documents (id, org_id, kind, title, filename, mime, size_bytes, sha256, version_label, document_date,
             equipment_model_id, location_id, page_count, text_status, injection_warning, uploaded_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
          [id, s.orgId, meta.kind, meta.title, file.name.slice(0, 200), mime, bytes.length, sha256(bytes), meta.versionLabel,
            meta.documentDate, meta.modelId, meta.locationId, extracted.pages.length, extracted.status,
            looksLikeInjection(extracted.pages), s.userId]);
        for (const [i, content] of extracted.pages.entries()) {
          await tx.query('INSERT INTO document_pages (org_id, document_id, page_no, content) VALUES ($1,$2,$3,$4)', [s.orgId, id, i + 1, content]);
        }
        await audit(tx, s, 'enviou documento', 'documento', id, { titulo: meta.title, sha256: sha256(bytes) });
      });
    } catch (error) {
      await deps.storage.remove(session.orgId, id);
      if ((error as { code?: string }).code === '23503') throw new HttpError(404, 'Equipamento ou ambiente não encontrado.');
      throw error;
    }
    return c.json({ id, textStatus: extracted.status }, 201);
  });

  app.get('/documents/:id/file', async (c) => {
    const id = idParam(c);
    const doc = await scoped(deps, c, (tx) => tx.one<{ filename: string; mime: Mime }>('SELECT filename, mime FROM documents WHERE id = $1', [id]));
    if (!doc) notFound();
    const bytes = await deps.storage.get(c.get('session').orgId, id);
    c.header('Content-Type', doc.mime === 'text/plain' ? 'text/plain; charset=utf-8' : doc.mime);
    c.header('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(doc.filename)}`);
    c.header('Cache-Control', 'private, no-store');
    return c.body(new Uint8Array(bytes));
  });

  app.get('/documents/:id/pages/:page', (c) => {
    const id = idParam(c);
    const page = parse(z.coerce.number().int().positive(), c.req.param('page'));
    return scoped(deps, c, async (tx) => {
      const read = await pagesOf(tx, id);
      if (page > read.pages.length) notFound();
      return c.json({ page, content: read.pages[page - 1], ocr: read.ocr.has(page) });
    });
  });

  app.post('/documents/:id/ocr', async (c) => {
    authorize(c, 'requirement.write');
    const id = idParam(c);
    const { ocr } = deps.config;
    if (ocr.engine === 'off') throw new HttpError(409, 'O OCR está desativado neste servidor.');
    const session = c.get('session');
    const doc = await scoped(deps, c, async (tx, s) => {
      const found = await tx.one<{ mime: Mime; textStatus: string }>('SELECT mime, text_status AS "textStatus" FROM documents WHERE id = $1', [id]);
      if (!found) notFound();
      if (found.mime === 'text/plain' || found.textStatus === 'ok') throw new HttpError(409, 'Este documento já tem texto legível.');
      // Um trabalho por instituição: OCR consome bastante processador.
      if (await tx.one(`SELECT 1 FROM ocr_runs WHERE status = 'running'`)) throw new HttpError(409, 'Já há um OCR em andamento. Aguarde.');
      await tx.query(
        `INSERT INTO ocr_runs (org_id, document_id, status, engine, created_by) VALUES ($1,$2,'running',$3,$4)
         ON CONFLICT (document_id) DO UPDATE SET status = 'running', engine = $3, message = NULL, created_by = $4`,
        [s.orgId, id, ocr.engine, s.userId]);
      await audit(tx, s, 'executou OCR', 'documento', id, { motor: ocr.engine });
      return found;
    });
    const run = async () => {
      try {
        const pages = await ocrPages(ocr, await deps.storage.get(session.orgId, id), doc.mime);
        await deps.db.org(session.orgId, async (tx) => {
          await tx.query('DELETE FROM ocr_pages WHERE document_id = $1', [id]);
          for (const [i, content] of pages.entries()) {
            await tx.query('INSERT INTO ocr_pages (org_id, document_id, page_no, content) VALUES ($1,$2,$3,$4)', [session.orgId, id, i + 1, content.replace(/\u0000/g, '')]);
          }
          const empty = pages.every((p) => !p.trim());
          await tx.query('UPDATE ocr_runs SET status = $1, message = $2 WHERE document_id = $3',
            [empty ? 'failed' : 'done', empty ? 'O OCR não encontrou texto.' : null, id]);
        });
      } catch (error) {
        console.error('Falha no OCR', id, error);
        await deps.db.org(session.orgId, (tx) => tx.query(`UPDATE ocr_runs SET status = 'failed', message = 'A leitura por OCR falhou.' WHERE document_id = $1`, [id]));
      }
    };
    void run().catch((e) => console.error(e));
    return c.json({ ok: true }, 202);
  });

  app.post('/models/:id/requirements', async (c) => {
    authorize(c, 'requirement.write');
    const modelId = idParam(c);
    const data = await body(c, requirementSchema);
    const attr = attribute(data.attributeKey);
    if (!attr) throw new HttpError(400, 'Item desconhecido.');
    const problem = requirementProblem(attr, data);
    if (problem) throw new HttpError(400, problem);
    if (data.operator === 'nao_aplicavel') {
      if (!data.justification) throw new HttpError(400, 'Justifique por que o item não se aplica.');
    } else if (!data.documentId || !data.page) {
      throw new HttpError(400, 'Todo requisito precisa de documento de origem e página.');
    }
    return scoped(deps, c, async (tx, s) => {
      if (!(await tx.one('SELECT 1 FROM equipment_models WHERE id = $1', [modelId]))) notFound();
      let verification: Verification = 'manual_sem_trecho';
      if (data.documentId) {
        const doc = await tx.one<{ page_count: number }>('SELECT page_count FROM documents WHERE id = $1', [data.documentId]);
        if (!doc) notFound();
        if (data.page && doc.page_count > 0 && data.page > doc.page_count) throw new HttpError(400, `O documento tem ${doc.page_count} página(s).`);
        const read = await pagesOf(tx, data.documentId);
        verification = verifyClaim(
          { quote: data.quote, page: data.page, value: typeof data.value === 'number' ? data.value : null, valueMax: data.valueMax, unit: data.unit },
          read.pages, attr, read.ocr);
      }
      const id = await insertRequirement(tx, s, modelId, data, 'manual', verification, null);
      await audit(tx, s, 'registrou requisito candidato', 'requisito', id, { item: attr.label });
      return c.json({ id, verification }, 201);
    });
  });

  /** Corrigir um candidato ou revisar um aprovado cria uma nova versão; a anterior permanece no histórico. */
  app.post('/requirements/:id/revise', async (c) => {
    authorize(c, 'requirement.write');
    const id = idParam(c);
    const data = await body(c, requirementSchema);
    return scoped(deps, c, async (tx, s) => {
      const old = await tx.one<{ modelId: string; attributeKey: string; version: number; status: string }>(
        'SELECT equipment_model_id AS "modelId", attribute_key AS "attributeKey", version, status FROM requirements WHERE id = $1', [id]);
      if (!old) notFound();
      if (!['candidate', 'approved'].includes(old.status)) throw new HttpError(409, 'Esta versão já foi substituída ou rejeitada.');
      if (old.attributeKey !== data.attributeKey) throw new HttpError(400, 'A revisão não pode trocar o item avaliado.');
      const attr = attribute(data.attributeKey)!;
      const problem = requirementProblem(attr, data);
      if (problem) throw new HttpError(400, problem);
      const read = data.documentId ? await pagesOf(tx, data.documentId) : null;
      const verification = read
        ? verifyClaim(
          { quote: data.quote, page: data.page, value: typeof data.value === 'number' ? data.value : null, valueMax: data.valueMax, unit: data.unit },
          read.pages, attr, read.ocr)
        : 'manual_sem_trecho';
      // O candidato corrigido sai de cena; o aprovado continua valendo até a nova versão ser aprovada.
      if (old.status === 'candidate') await tx.query(`UPDATE requirements SET status = 'superseded' WHERE id = $1`, [id]);
      const newId = await insertRequirement(tx, s, old.modelId, data, 'manual', verification, { id, version: old.version });
      await audit(tx, s, 'revisou requisito', 'requisito', newId, { anterior: id });
      return c.json({ id: newId, verification }, 201);
    });
  });

  app.post('/requirements/:id/review', async (c) => {
    authorize(c, 'requirement.review');
    const id = idParam(c);
    const data = await body(c, z.object({
      decision: z.enum(['approve', 'reject']),
      criticality: z.enum(Object.keys(CRITICALITY) as [Criticality, ...Criticality[]]).default('a_definir'),
      conditionResolved: z.boolean().default(false),
      checkedOriginal: z.boolean().default(false),
      note: optionalText(1000),
    }));
    return scoped(deps, c, async (tx, s) => {
      const req = await tx.one<{ status: string; verification: Verification; previous_id: string | null; operator: string }>(
        'SELECT status, verification, previous_id, operator FROM requirements WHERE id = $1', [id]);
      if (!req) notFound();
      const rejectingApproved = data.decision === 'reject' && req.status === 'approved';
      if (req.status !== 'candidate' && !rejectingApproved) throw new HttpError(409, 'Este requisito já foi revisado.');
      if (rejectingApproved && !data.note) throw new HttpError(400, 'Justifique a revogação de um requisito aprovado.');
      if (data.decision === 'approve' && req.operator !== 'nao_aplicavel' && req.verification !== 'conferida' && !data.checkedOriginal) {
        throw new HttpError(409, 'A conferência automática não confirmou este item. Confira a página original e marque a confirmação.');
      }
      if (data.decision === 'approve' && req.previous_id) {
        await tx.query(`UPDATE requirements SET status = 'superseded' WHERE id = $1 AND status = 'approved'`, [req.previous_id]);
      }
      await tx.query(
        `UPDATE requirements SET status = $1, criticality = $2, condition_resolved = $3, review_note = $4, reviewed_by = $5,
           reviewed_at = now(), reviewer_registration = $6 WHERE id = $7`,
        [data.decision === 'approve' ? 'approved' : 'rejected', data.criticality, data.conditionResolved, data.note, s.userId, s.registration, id]);
      await audit(tx, s, data.decision === 'approve' ? 'aprovou requisito' : 'rejeitou requisito', 'requisito', id,
        { criticidade: data.criticality, conferiuOriginal: data.checkedOriginal, registro: s.registration });
      return c.json({ ok: true });
    });
  });

  app.post('/models/:id/extract', async (c) => {
    authorize(c, 'requirement.write');
    const modelId = idParam(c);
    const { documentId, provider } = await body(c, z.object({ documentId: z.guid(), provider: z.enum(['ia', 'padrao']) }));
    if (provider === 'ia' && !deps.config.aiProviders.length) throw new HttpError(409, 'A IA não está configurada neste servidor.');
    let ai: AiProvider | undefined;

    const session = c.get('session');
    const prepared = await scoped(deps, c, async (tx, s) => {
      const model = await tx.one<{ family: Family; manufacturer: string; model: string; variant: string | null }>(
        'SELECT family, manufacturer, model, variant FROM equipment_models WHERE id = $1', [modelId]);
      const doc = await tx.one<{ mime: Mime; textStatus: string; title: string; injection: boolean }>(
        'SELECT mime, text_status AS "textStatus", title, injection_warning AS injection FROM documents WHERE id = $1', [documentId]);
      if (!model || !doc) notFound();
      const read = await pagesOf(tx, documentId);
      if (doc.mime.startsWith('image/') && !read.ocr.size) throw new HttpError(409, 'Leia a imagem com OCR antes de extrair requisitos.');
      if (provider === 'ia') {
        const org = await tx.one<{ provider: string | null }>('SELECT ai_provider AS provider FROM organizations');
        if (!org?.provider) throw new HttpError(409, 'A instituição não autorizou o envio de documentos para IA (Configurações).');
        ai = deps.config.aiProviders.find((p) => p.id === org.provider);
        if (!ai) throw new HttpError(409, 'O provedor autorizado não está configurado neste servidor.');
      } else if (!read.pages.some((p) => p.trim())) {
        // Falta de texto nunca é lida como "sem requisitos".
        throw new HttpError(409, 'Este documento não tem texto legível (provável digitalização). Leia-o com OCR, use a extração por IA ou registre à mão.');
      }
      if (await tx.one(`SELECT 1 FROM extraction_jobs WHERE document_id = $1 AND equipment_model_id = $2 AND status = 'running'`, [documentId, modelId])) {
        throw new HttpError(409, 'Já há uma extração em andamento para este documento.');
      }
      const job = await tx.one<{ id: string }>(
        `INSERT INTO extraction_jobs (org_id, document_id, equipment_model_id, provider, model, status, created_by)
         VALUES ($1,$2,$3,$4,$5,'running',$6) RETURNING id`,
        [s.orgId, documentId, modelId, provider, ai ? `${ai.id}: ${ai.model}` : null, s.userId]);
      await audit(tx, s, ai ? 'enviou documento à IA' : 'executou extração local', 'documento', documentId,
        { job: job!.id, ...(ai && { provedor: ai.id, modelo: ai.model, destino: ai.host }) });
      return { model, doc, jobId: job!.id, read };
    });

    const run = async () => {
      const { model, doc, read, jobId } = prepared;
      const { pages } = read;
      try {
        const extraction = ai
          ? await extractWithProvider(ai, { ...model, mime: doc.mime, pages, bytes: await deps.storage.get(session.orgId, documentId) })
          : extractByPattern(pages, model.family);
        await deps.db.org(session.orgId, async (tx) => {
          const result = await storeExtraction(tx, session, modelId, documentId, extraction, read, provider);
          if (doc.injection) result.messages.unshift('Atenção: o documento contém texto com aparência de instrução a sistemas de IA. Revise com cuidado redobrado.');
          if (read.ocr.size) result.messages.unshift(`Páginas lidas por OCR (${[...read.ocr].join(', ')}): confira cada número no original.`);
          else if (doc.textStatus !== 'ok') result.messages.unshift('Parte do documento não tem texto legível: confira essas páginas no original.');
          if (!result.saved) result.messages.push('Nenhum candidato novo. Isso não significa que o documento não traga exigências.');
          await tx.query(
            `UPDATE extraction_jobs SET status = 'done', candidates = $1, flagged = $2, messages = $3, finished_at = now() WHERE id = $4`,
            [result.saved, result.flagged, JSON.stringify(result.messages), jobId]);
        });
      } catch (error) {
        console.error('Falha na extração', jobId, error);
        const message = error instanceof Error && /^(Extração|PDF|A IA)/.test(error.message)
          ? error.message
          : 'A extração falhou. Verifique a credencial da IA e a conexão, ou registre os requisitos manualmente.';
        await deps.db.org(session.orgId, (tx) => tx.query(
          `UPDATE extraction_jobs SET status = 'failed', messages = $1, finished_at = now() WHERE id = $2`,
          [JSON.stringify([message]), jobId]));
      }
    };

    if (provider === 'padrao') await run();
    else void run().catch((e) => console.error(e));
    return c.json({ jobId: prepared.jobId }, 202);
  });

  return app;
}
