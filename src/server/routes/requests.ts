import { Hono } from 'hono';
import { z } from 'zod';
import type { Tx } from '../db/index.js';
import { isStale, latestEvaluation, prepare, roomPath, type StoredEvaluation } from '../evaluation.js';
import { audit, authorize, body, can, HttpError, idParam, notFound, optionalDate, optionalId, optionalText, parse, scoped, text, type Deps, type Env, type Session } from '../http.js';
import { renderReport, type ReportData } from '../reports/pdf.js';
import { evaluate, type Finding } from '../../engine/evaluate.js';
import { FINDING_STATUS, GATED_STAGES, OPINIONS, STAGE_FLOW, STAGES, type FindingStatus, type Opinion, type Stage } from '../../shared/labels.js';

const money = z.number().min(0).max(1e11).nullish().transform((v) => v ?? null);

const requestSchema = z.object({
  title: text(),
  modelId: z.guid(),
  roomId: z.guid(),
  quantity: z.number().int().min(1).max(10_000),
  unitPrice: money,
  targetDate: optionalDate,
  ownerId: optionalId,
});

const REQUEST_SELECT = `
  SELECT p.id, p.title, p.equipment_model_id AS "modelId", p.room_id AS "roomId", p.quantity, p.unit_price AS "unitPrice", p.stage,
         p.owner_id AS "ownerId", u.name AS "ownerName", p.target_date AS "targetDate", p.created_at AS "createdAt",
         p.concluded_at AS "concludedAt", m.manufacturer, m.model, m.variant, m.family, l.name AS "roomName"
    FROM procurement_requests p
    JOIN equipment_models m ON m.id = p.equipment_model_id
    JOIN locations l ON l.id = p.room_id
    LEFT JOIN users u ON u.id = p.owner_id`;

interface RequestRow {
  id: string; title: string; modelId: string; roomId: string; quantity: number; unitPrice: number | null; stage: Stage;
  ownerId: string; ownerName: string; targetDate: string | null; createdAt: Date; concludedAt: Date | null;
  manufacturer: string; model: string; variant: string | null; family: string; roomName: string;
}

const PENDING_SELECT = `
  SELECT i.id, i.request_id AS "requestId", i.attribute_key AS "attributeKey", i.kind, i.title, i.description, i.critical,
         i.owner_id AS "ownerId", u.name AS "ownerName", i.due_date AS "dueDate", i.estimated_cost AS "estimatedCost", i.status,
         i.resolution_note AS "resolutionNote", i.resolved_at AS "resolvedAt", r.name AS "resolvedBy", i.created_at AS "createdAt"
    FROM pending_items i
    LEFT JOIN users u ON u.id = i.owner_id
    LEFT JOIN users r ON r.id = i.resolved_by`;

interface PendingRow {
  id: string; attributeKey: string | null; kind: ReportData['pending'][number]['kind']; title: string; critical: boolean;
  status: ReportData['pending'][number]['status']; ownerName: string | null; dueDate: string | null; estimatedCost: number | null;
}

const OPEN = `status IN ('aberta','em_andamento')`;

async function opinionsOf(tx: Tx, requestId: string) {
  return tx.query<ReportData['opinions'][number] & { evaluationId: string }>(
    `SELECT o.decision, o.justification, o.registration, o.created_at AS "createdAt", o.evaluation_id AS "evaluationId",
            u.name AS "userName", e.seq
       FROM opinions o JOIN users u ON u.id = o.user_id JOIN evaluations e ON e.id = o.evaluation_id
      WHERE o.request_id = $1 ORDER BY o.created_at DESC`, [requestId]);
}

async function eventsOf(tx: Tx, requestId: string) {
  return tx.query<ReportData['events'][number] & { fromStage: Stage | null }>(
    `SELECT e.from_stage AS "fromStage", e.to_stage AS "toStage", e.is_exception AS "isException", e.justification, e.blockers,
            u.name AS "userName", e.created_at AS "createdAt"
       FROM request_events e JOIN users u ON u.id = e.user_id WHERE e.request_id = $1 ORDER BY e.created_at`, [requestId]);
}

/** Motivos que impedem comprometer recurso. Lista vazia significa liberado para a decisão humana. */
async function blockersFor(tx: Tx, requestId: string, evaluation: StoredEvaluation | null, stale: boolean, requireOpinion = true) {
  if (!evaluation) return ['Ainda não há avaliação de infraestrutura.'];
  const blockers: string[] = [];
  if (stale) blockers.push('Os dados mudaram depois da última avaliação. Reavalie.');
  if (evaluation.result.summary.blocking) blockers.push(`${evaluation.result.summary.blocking} item(ns) da avaliação impedem a conclusão (críticos ou com criticidade a definir).`);
  const pending = await tx.one<{ n: number }>(`SELECT count(*)::int AS n FROM pending_items WHERE request_id = $1 AND critical AND ${OPEN}`, [requestId]);
  if (pending!.n) blockers.push(`${pending!.n} pendência(s) impeditiva(s) em aberto.`);
  if (requireOpinion) {
    const opinion = (await opinionsOf(tx, requestId)).find((o) => o.evaluationId === evaluation.id);
    if (!opinion || !['sem_ressalvas', 'com_ressalvas'].includes(opinion.decision)) {
      blockers.push('Falta parecer favorável de profissional habilitado sobre a avaliação atual.');
    }
  }
  return blockers;
}

async function recordEvent(
  tx: Tx, s: Session, requestId: string, from: Stage | null, to: Stage,
  extra: { exception?: boolean; justification?: string | null; blockers?: string[] } = {},
) {
  await tx.query(
    `INSERT INTO request_events (org_id, request_id, from_stage, to_stage, is_exception, justification, blockers, user_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [s.orgId, requestId, from, to, extra.exception ?? false, extra.justification ?? null, JSON.stringify(extra.blockers ?? []), s.userId]);
}

/** Mantém uma pendência aberta por item não resolvido, sem apagar o que a equipe preencheu. */
async function syncPending(tx: Tx, s: Session, requestId: string, findings: Finding[]) {
  for (const f of findings) {
    if (!f.pendingKind) continue;
    const title = `${f.label}: ${FINDING_STATUS[f.status].toLowerCase()}`;
    const description = `${f.explanation}${f.action ? ` ${f.action}` : ''}`;
    const open = await tx.one<{ id: string }>(
      `SELECT id FROM pending_items WHERE request_id = $1 AND attribute_key = $2 AND ${OPEN} LIMIT 1`, [requestId, f.attributeKey]);
    if (open) {
      await tx.query('UPDATE pending_items SET kind = $1, title = $2, description = $3, critical = $4 WHERE id = $5',
        [f.pendingKind, title, description, f.blocking, open.id]);
      continue;
    }
    const dismissed = await tx.one(
      `SELECT 1 FROM pending_items WHERE request_id = $1 AND attribute_key = $2 AND status = 'dispensada' AND title = $3`,
      [requestId, f.attributeKey, title]);
    if (dismissed) continue;
    await tx.query(
      'INSERT INTO pending_items (org_id, request_id, attribute_key, kind, title, description, critical) VALUES ($1,$2,$3,$4,$5,$6,$7)',
      [s.orgId, requestId, f.attributeKey, f.pendingKind, title, description, f.blocking]);
  }
}

const csvCell = (value: unknown) => {
  let s = value === null || value === undefined ? '' : String(value);
  // Evita que planilhas interpretem o conteúdo como fórmula.
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
};
const csv = (rows: unknown[][]) => '\uFEFF' + rows.map((r) => r.map(csvCell).join(';')).join('\r\n');

export function requestRoutes(deps: Deps) {
  const app = new Hono<Env>();

  app.get('/requests', (c) => scoped(deps, c, async (tx) => c.json(await tx.query(
    `SELECT x.*, e.result->'summary' AS summary,
            (SELECT count(*)::int FROM pending_items i WHERE i.request_id = x.id AND i.status IN ('aberta','em_andamento')) AS "openPending",
            EXISTS (SELECT 1 FROM request_events v WHERE v.request_id = x.id AND v.is_exception) AS "hasException"
       FROM (${REQUEST_SELECT}) x
       LEFT JOIN LATERAL (SELECT result FROM evaluations WHERE request_id = x.id ORDER BY seq DESC LIMIT 1) e ON true
      ORDER BY x."createdAt" DESC`))));

  app.post('/requests', async (c) => {
    authorize(c, 'request.write');
    const data = await body(c, requestSchema);
    return scoped(deps, c, async (tx, s) => {
      if (!(await tx.one('SELECT 1 FROM equipment_models WHERE id = $1', [data.modelId]))) notFound();
      if (!(await tx.one(`SELECT 1 FROM locations WHERE id = $1 AND kind = 'room'`, [data.roomId]))) notFound();
      const row = await tx.one<{ id: string }>(
        `INSERT INTO procurement_requests (org_id, title, equipment_model_id, room_id, quantity, unit_price, target_date, owner_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [s.orgId, data.title, data.modelId, data.roomId, data.quantity, data.unitPrice, data.targetDate, data.ownerId ?? s.userId]);
      await recordEvent(tx, s, row!.id, null, 'necessidade');
      await audit(tx, s, 'abriu processo', 'aquisição', row!.id, { titulo: data.title });
      return c.json(row, 201);
    });
  });

  app.patch('/requests/:id', async (c) => {
    authorize(c, 'request.write');
    const id = idParam(c);
    const data = await body(c, requestSchema);
    return scoped(deps, c, async (tx, s) => {
      const current = await tx.one<{ stage: Stage; modelId: string; roomId: string; quantity: number }>(
        'SELECT stage, equipment_model_id AS "modelId", room_id AS "roomId", quantity FROM procurement_requests WHERE id = $1', [id]);
      if (!current) notFound();
      const changesScope = current.modelId !== data.modelId || current.roomId !== data.roomId || current.quantity !== data.quantity;
      if (changesScope && GATED_STAGES.includes(current.stage)) {
        throw new HttpError(409, 'Depois da ordem de fornecimento, volte a etapa antes de trocar equipamento, sala ou quantidade.');
      }
      if (!(await tx.one('SELECT 1 FROM equipment_models WHERE id = $1', [data.modelId]))) notFound();
      if (!(await tx.one(`SELECT 1 FROM locations WHERE id = $1 AND kind = 'room'`, [data.roomId]))) notFound();
      await tx.query(
        `UPDATE procurement_requests SET title = $1, equipment_model_id = $2, room_id = $3, quantity = $4, unit_price = $5,
           target_date = $6, owner_id = coalesce($7, owner_id) WHERE id = $8`,
        [data.title, data.modelId, data.roomId, data.quantity, data.unitPrice, data.targetDate, data.ownerId, id]);
      await audit(tx, s, 'editou processo', 'aquisição', id, data);
      return c.json({ ok: true });
    });
  });

  app.get('/requests/:id', (c) => {
    const id = idParam(c);
    return scoped(deps, c, async (tx) => {
      const request = await tx.one<RequestRow>(`${REQUEST_SELECT} WHERE p.id = $1`, [id]);
      if (!request) notFound();
      const evaluation = await latestEvaluation(tx, id);
      const stale = evaluation ? await isStale(tx, id, evaluation) : false;
      const pending = await tx.query<PendingRow>(`${PENDING_SELECT} WHERE i.request_id = $1 ORDER BY i.critical DESC, i.created_at`, [id]);
      // Referência de custo: somente histórico real da própria instituição, com ao menos 3 casos.
      const history = await tx.query<{ attributeKey: string; median: number; n: number }>(
        `SELECT attribute_key AS "attributeKey", percentile_cont(0.5) WITHIN GROUP (ORDER BY estimated_cost::float8) AS median, count(*)::int AS n
           FROM pending_items WHERE status = 'resolvida' AND estimated_cost IS NOT NULL AND request_id <> $1
          GROUP BY attribute_key HAVING count(*) >= 3`, [id]);
      return c.json({
        request: { ...request, roomPath: await roomPath(tx, request.roomId) },
        evaluation, stale, pending,
        costHistory: Object.fromEntries(history.map((h) => [h.attributeKey, { median: h.median, count: h.n }])),
        opinions: await opinionsOf(tx, id),
        events: await eventsOf(tx, id),
        blockers: await blockersFor(tx, id, evaluation, stale),
      });
    });
  });

  app.post('/requests/:id/evaluate', async (c) => {
    authorize(c, 'evaluation.run');
    const id = idParam(c);
    return scoped(deps, c, async (tx, s) => {
      const { input, hash, context } = await prepare(tx, id);
      const request = await tx.one<{ stage: Stage }>('SELECT stage FROM procurement_requests WHERE id = $1 FOR UPDATE', [id]);
      const result = evaluate(input);
      const row = await tx.one<{ id: string; seq: number }>(
        `INSERT INTO evaluations (org_id, request_id, seq, engine_version, inputs_hash, result, context, created_by)
         VALUES ($1,$2,(SELECT coalesce(max(seq),0)+1 FROM evaluations WHERE request_id = $2),$3,$4,$5,$6,$7) RETURNING id, seq`,
        [s.orgId, id, result.engineVersion, hash, JSON.stringify(result), JSON.stringify(context), s.userId]);
      await syncPending(tx, s, id, result.findings);
      if (request!.stage === 'necessidade') {
        await tx.query(`UPDATE procurement_requests SET stage = 'analise' WHERE id = $1`, [id]);
        await recordEvent(tx, s, id, 'necessidade', 'analise');
      }
      await audit(tx, s, 'avaliou infraestrutura', 'aquisição', id, { avaliacao: row!.seq, bloqueios: result.summary.blocking });
      return c.json({ ...row, summary: result.summary }, 201);
    });
  });

  app.post('/requests/:id/opinion', async (c) => {
    authorize(c, 'opinion.write');
    const id = idParam(c);
    const data = await body(c, z.object({
      evaluationId: z.guid(),
      decision: z.enum(Object.keys(OPINIONS) as [Opinion, ...Opinion[]]),
      justification: z.string().trim().min(15, 'descreva a justificativa (mínimo 15 caracteres)').max(4000),
    }));
    return scoped(deps, c, async (tx, s) => {
      const evaluation = await latestEvaluation(tx, id);
      if (!evaluation || evaluation.id !== data.evaluationId) throw new HttpError(409, 'Há uma avaliação mais recente. Revise-a antes de emitir o parecer.');
      const favorable = data.decision === 'sem_ressalvas' || data.decision === 'com_ressalvas';
      if (favorable) {
        const blockers = await blockersFor(tx, id, evaluation, await isStale(tx, id, evaluation), false);
        if (blockers.length) throw new HttpError(409, 'Não é possível emitir parecer favorável com itens impeditivos em aberto.', blockers);
        const counts = evaluation.result.summary.counts;
        const open = (['divergente', 'conflitante', 'desconhecido', 'evidencia_vencida'] as FindingStatus[]).some((k) => counts[k] > 0);
        if (data.decision === 'sem_ressalvas' && open) throw new HttpError(409, 'Há itens não resolvidos: use "com ressalvas" e descreva-as.');
      }
      await tx.query(
        'INSERT INTO opinions (org_id, request_id, evaluation_id, decision, justification, user_id, registration) VALUES ($1,$2,$3,$4,$5,$6,$7)',
        [s.orgId, id, evaluation.id, data.decision, data.justification, s.userId, s.registration]);
      await audit(tx, s, 'emitiu parecer', 'aquisição', id, { decisao: data.decision, avaliacao: evaluation.seq });
      return c.json({ ok: true }, 201);
    });
  });

  app.post('/requests/:id/stage', async (c) => {
    authorize(c, 'request.advance');
    const id = idParam(c);
    const data = await body(c, z.object({
      stage: z.enum(Object.keys(STAGES) as [Stage, ...Stage[]]),
      justification: optionalText(2000),
      exception: z.boolean().default(false),
    }));
    // A exceção é um direito da engenharia e da administração.
    const session = c.get('session');
    return scoped(deps, c, async (tx, s) => {
      const request = await tx.one<{ stage: Stage }>('SELECT stage FROM procurement_requests WHERE id = $1 FOR UPDATE', [id]);
      if (!request) notFound();
      const from = STAGE_FLOW.indexOf(request.stage);
      const to = STAGE_FLOW.indexOf(data.stage);
      const forward = data.stage !== 'cancelado' && to === from + 1;
      const backward = from >= 0 && to >= 0 && to < from;
      const reopen = request.stage === 'cancelado' && data.stage === 'necessidade';
      if (!forward && !backward && !reopen && !(data.stage === 'cancelado' && request.stage !== 'cancelado' && request.stage !== 'concluido')) {
        throw new HttpError(409, 'Mudança de etapa não permitida: avance uma etapa por vez.');
      }
      if (!forward && !data.justification) throw new HttpError(400, 'Justifique o retorno, cancelamento ou reabertura.');

      let blockers: string[] = [];
      let exception = false;
      if (forward && GATED_STAGES.includes(data.stage)) {
        const evaluation = await latestEvaluation(tx, id);
        blockers = await blockersFor(tx, id, evaluation, evaluation ? await isStale(tx, id, evaluation) : false);
        if (blockers.length) {
          if (!data.exception) throw new HttpError(409, 'Esta etapa está bloqueada.', blockers);
          if (!can(session, 'request.exception')) throw new HttpError(403, 'Somente engenharia ou administração registram exceção.');
          if ((data.justification?.length ?? 0) < 30) throw new HttpError(400, 'A exceção exige justificativa de ao menos 30 caracteres.');
          exception = true;
        }
      }
      await tx.query(`UPDATE procurement_requests SET stage = $1, concluded_at = CASE WHEN $1 = 'concluido' THEN now() ELSE NULL END WHERE id = $2`, [data.stage, id]);
      await recordEvent(tx, s, id, request.stage, data.stage, { exception, justification: data.justification, blockers: exception ? blockers : [] });
      await audit(tx, s, exception ? 'avançou com exceção' : 'mudou etapa', 'aquisição', id, { de: request.stage, para: data.stage, bloqueios: blockers });
      return c.json({ ok: true, exception });
    });
  });

  app.patch('/pending/:id', async (c) => {
    authorize(c, 'pending.write');
    const id = idParam(c);
    const data = await body(c, z.object({
      ownerId: optionalId,
      dueDate: optionalDate,
      estimatedCost: money,
      status: z.enum(['aberta', 'em_andamento', 'resolvida', 'dispensada']),
      resolutionNote: optionalText(2000),
    }));
    return scoped(deps, c, async (tx, s) => {
      const item = await tx.one<{ status: string; critical: boolean }>('SELECT status, critical FROM pending_items WHERE id = $1', [id]);
      if (!item) notFound();
      const closing = data.status === 'resolvida' || data.status === 'dispensada';
      if (closing && !data.resolutionNote) throw new HttpError(400, 'Descreva como a pendência foi resolvida ou por que foi dispensada.');
      if (data.status === 'dispensada' && item.critical && !can(c.get('session'), 'request.exception')) {
        throw new HttpError(403, 'Somente engenharia ou administração dispensam pendência impeditiva.');
      }
      await tx.query(
        `UPDATE pending_items SET owner_id = $1, due_date = $2, estimated_cost = $3, status = $4, resolution_note = $5,
           resolved_by = $6, resolved_at = CASE WHEN $6::uuid IS NULL THEN NULL ELSE coalesce(resolved_at, now()) END WHERE id = $7`,
        [data.ownerId, data.dueDate, data.estimatedCost, data.status, data.resolutionNote, closing ? s.userId : null, id]);
      await audit(tx, s, 'atualizou pendência', 'pendência', id, { status: data.status, custo: data.estimatedCost });
      return c.json({ ok: true });
    });
  });

  app.get('/requests/:id/report.pdf', async (c) => {
    const id = idParam(c);
    const { type } = parse(z.object({ type: z.enum(['tecnico', 'administrativo']).default('tecnico') }), c.req.query());
    const data = await scoped(deps, c, async (tx, s): Promise<ReportData | null> => {
      const request = await tx.one<RequestRow>(`${REQUEST_SELECT} WHERE p.id = $1`, [id]);
      if (!request) notFound();
      const evaluation = await latestEvaluation(tx, id);
      if (!evaluation) return null;
      const org = await tx.one<{ name: string }>('SELECT name FROM organizations');
      await audit(tx, s, 'emitiu relatório', 'aquisição', id, { tipo: type, avaliacao: evaluation.seq });
      return {
        type, orgName: org!.name, generatedBy: s.name, stage: request.stage, unitPrice: request.unitPrice, evaluation,
        stale: await isStale(tx, id, evaluation),
        opinions: await opinionsOf(tx, id),
        events: await eventsOf(tx, id),
        pending: await tx.query(`${PENDING_SELECT} WHERE i.request_id = $1 ORDER BY i.critical DESC, i.created_at`, [id]),
      };
    });
    if (!data) throw new HttpError(409, 'Avalie a infraestrutura antes de emitir o relatório.');
    c.header('Content-Type', 'application/pdf');
    c.header('Content-Disposition', `attachment; filename="infracheck-${type}-${id.slice(0, 8)}.pdf"`);
    return c.body(new Uint8Array(await renderReport(data)));
  });

  app.get('/requests/:id/findings.csv', (c) => {
    const id = idParam(c);
    return scoped(deps, c, async (tx) => {
      const evaluation = await latestEvaluation(tx, id);
      if (!evaluation) notFound();
      const rows = evaluation.result.findings.map((f) => [
        f.label, FINDING_STATUS[f.status], f.criticality, f.blocking ? 'sim' : 'não', f.explanation,
        f.requirements.map((r) => [r.source.documentTitle, r.source.page && `p. ${r.source.page}`].filter(Boolean).join(' ')).join(' | '),
        f.action ?? '',
      ]);
      c.header('Content-Type', 'text/csv; charset=utf-8');
      c.header('Content-Disposition', `attachment; filename="infracheck-itens-${id.slice(0, 8)}.csv"`);
      return c.body(csv([['Item', 'Situação', 'Criticidade', 'Impede conclusão', 'Explicação', 'Fontes', 'A avaliar'], ...rows]));
    });
  });

  app.get('/dashboard', (c) => scoped(deps, c, async (tx) => {
    const requests = await tx.query<RequestRow & { result: StoredEvaluation['result'] | null; evaluatedAt: Date | null }>(
      `SELECT x.*, e.result, e.created_at AS "evaluatedAt" FROM (${REQUEST_SELECT}) x
         LEFT JOIN LATERAL (SELECT result, created_at FROM evaluations WHERE request_id = x.id ORDER BY seq DESC LIMIT 1) e ON true`);
    const open = requests.filter((r) => r.stage !== 'concluido' && r.stage !== 'cancelado');
    const pending = await tx.query<{ estimatedCost: number | null; dueDate: string | null; critical: boolean; requestId: string }>(
      `SELECT i.estimated_cost AS "estimatedCost", i.due_date AS "dueDate", i.critical, i.request_id AS "requestId"
         FROM pending_items i JOIN procurement_requests p ON p.id = i.request_id
        WHERE i.status IN ('aberta','em_andamento') AND p.stage NOT IN ('concluido','cancelado')`);
    const stats = await tx.one<{ rooms: number; roomsEvaluated: number; models: number; exceptions: number; resolveDays: number | null }>(
      `SELECT (SELECT count(*)::int FROM locations WHERE kind = 'room') AS rooms,
              (SELECT count(DISTINCT p.room_id)::int FROM procurement_requests p JOIN evaluations e ON e.request_id = p.id) AS "roomsEvaluated",
              (SELECT count(*)::int FROM equipment_models) AS models,
              (SELECT count(DISTINCT request_id)::int FROM request_events WHERE is_exception) AS exceptions,
              (SELECT avg(extract(epoch FROM resolved_at - created_at) / 86400)::float8 FROM pending_items WHERE status = 'resolvida') AS "resolveDays"`);

    const byStage = Object.fromEntries(Object.keys(STAGES).map((k) => [k, 0])) as Record<Stage, number>;
    for (const r of requests) byStage[r.stage]++;
    const findingCounts = Object.fromEntries(Object.keys(FINDING_STATUS).map((k) => [k, 0])) as Record<FindingStatus, number>;
    for (const r of open) for (const f of r.result?.findings ?? []) findingCounts[f.status]++;
    const concluded = requests.filter((r) => r.concludedAt);
    const today = new Date().toISOString().slice(0, 10);

    return c.json({
      total: requests.length,
      byStage,
      findingCounts,
      rooms: stats!.rooms,
      roomsEvaluated: stats!.roomsEvaluated,
      models: stats!.models,
      exceptions: stats!.exceptions,
      awaitingInstallation: open.filter((r) => ['ordem_fornecimento', 'recebimento', 'instalacao'].includes(r.stage)).length,
      notEvaluated: open.filter((r) => !r.result).length,
      attention: open
        .map((r) => ({ id: r.id, title: r.title, stage: r.stage, roomName: r.roomName, blocking: r.result?.summary.blocking ?? null }))
        .filter((r) => r.blocking === null || r.blocking > 0)
        .slice(0, 8),
      investment: {
        equipment: open.reduce((s, r) => s + (r.unitPrice ?? 0) * r.quantity, 0),
        equipmentMissing: open.filter((r) => r.unitPrice === null).length,
        adequacy: pending.reduce((s, p) => s + (p.estimatedCost ?? 0), 0),
        adequacyMissing: pending.filter((p) => p.estimatedCost === null).length,
      },
      pending: {
        open: pending.length,
        critical: pending.filter((p) => p.critical).length,
        overdue: pending.filter((p) => p.dueDate && p.dueDate < today).length,
      },
      indicators: {
        daysToConclude: concluded.length
          ? concluded.reduce((s, r) => s + (r.concludedAt!.getTime() - r.createdAt.getTime()) / 86_400_000, 0) / concluded.length
          : null,
        concluded: concluded.length,
        daysToResolve: stats!.resolveDays,
      },
    });
  }));

  app.get('/pending.csv', (c) => scoped(deps, c, async (tx) => {
    const rows = await tx.query<PendingRow & { requestTitle: string }>(
      `SELECT x.*, p.title AS "requestTitle" FROM (${PENDING_SELECT}) x JOIN procurement_requests p ON p.id = x."requestId" ORDER BY p.title`);
    c.header('Content-Type', 'text/csv; charset=utf-8');
    c.header('Content-Disposition', 'attachment; filename="infracheck-pendencias.csv"');
    return c.body(csv([
      ['Processo', 'Pendência', 'Tipo', 'Situação', 'Impede conclusão', 'Responsável', 'Prazo', 'Custo estimado'],
      ...rows.map((r) => [r.requestTitle, r.title, r.kind, r.status, r.critical ? 'sim' : 'não', r.ownerName, r.dueDate, r.estimatedCost]),
    ]));
  }));

  return app;
}
