import { sha256 } from './auth.js';
import type { Tx } from './db/index.js';
import { notFound } from './http.js';
import { OBSERVATION_SELECT } from './routes/infra.js';
import { REQUIREMENT_SELECT } from './routes/equipment.js';
import { ENGINE_VERSION, evaluate, type EvaluationInput, type EvaluationResult, type ObservationInput, type RequirementInput } from '../engine/evaluate.js';
import type { Family } from '../shared/catalog.js';

export const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());

export interface EvaluationContext {
  requestTitle: string;
  quantity: number;
  equipment: { family: Family; manufacturer: string; model: string; variant: string | null };
  roomPath: string;
  today: string;
}

type RequirementRow = RequirementInput & { documentTitle: string | null; versionLabel: string | null; page: number | null; quote: string | null;
  reviewedByName: string | null; reviewerRegistration: string | null; reviewedAt: Date | null };
type ObservationRow = ObservationInput & {
  evidenceTitle: string | null; recordedBy: string | null; verifiedBy: string | null; notes: string | null; verifiedAt: Date | null;
};

export async function roomPath(tx: Tx, roomId: string): Promise<string> {
  const rows = await tx.query<{ name: string }>(
    `WITH RECURSIVE up AS (
       SELECT id, parent_id, name, 0 AS depth FROM locations WHERE id = $1
       UNION ALL SELECT l.id, l.parent_id, l.name, up.depth + 1 FROM locations l JOIN up ON l.id = up.parent_id
     ) SELECT name FROM up ORDER BY depth DESC`, [roomId]);
  return rows.map((r) => r.name).join(' / ');
}

/** Reúne o que o motor precisa e calcula a impressão digital das entradas. */
export async function prepare(tx: Tx, requestId: string) {
  const request = await tx.one<{
    title: string; quantity: number; modelId: string; roomId: string;
    family: Family; manufacturer: string; model: string; variant: string | null;
  }>(
    `SELECT p.title, p.quantity, p.equipment_model_id AS "modelId", p.room_id AS "roomId", m.family, m.manufacturer, m.model, m.variant
       FROM procurement_requests p JOIN equipment_models m ON m.id = p.equipment_model_id WHERE p.id = $1`, [requestId]);
  if (!request) notFound();

  const requirementRows = await tx.query<RequirementRow>(
    `${REQUIREMENT_SELECT} WHERE r.equipment_model_id = $1 AND r.status IN ('approved','candidate') ORDER BY r.id`, [request.modelId]);
  const observationRows = await tx.query<ObservationRow>(
    `${OBSERVATION_SELECT} WHERE o.room_id = $1 AND o.status = 'active' ORDER BY o.id`, [request.roomId]);

  const requirements: RequirementInput[] = requirementRows.map((r) => ({
    id: r.id, attributeKey: r.attributeKey, operator: r.operator, value: r.value, valueMax: r.valueMax, unit: r.unit,
    tolerancePct: r.tolerancePct, condition: r.condition, conditionResolved: r.conditionResolved, variant: r.variant,
    criticality: r.criticality, status: r.status, justification: r.justification, version: r.version,
    source: { documentTitle: r.documentTitle, versionLabel: r.versionLabel, page: r.page, quote: r.quote },
    approval: r.status === 'approved' && r.reviewedByName && r.reviewedAt
      ? { name: r.reviewedByName, registration: r.reviewerRegistration ?? '', at: new Date(r.reviewedAt).toISOString() }
      : null,
  }));
  const observations: ObservationInput[] = observationRows.map((o) => ({
    id: o.id, attributeKey: o.attributeKey, value: o.value, unit: o.unit, method: o.method, observedAt: o.observedAt,
    validUntil: o.validUntil, verified: o.verifiedAt !== null,
    source: { evidenceTitle: o.evidenceTitle, recordedBy: o.recordedBy, verifiedBy: o.verifiedBy, notes: o.notes },
  }));

  const input: EvaluationInput = {
    family: request.family, modelVariant: request.variant, requirements, observations, today: today(),
  };
  const hash = sha256(JSON.stringify([
    ENGINE_VERSION, request.modelId, request.roomId, request.variant, request.quantity, requirements, observations,
  ]));
  const context: EvaluationContext = {
    requestTitle: request.title,
    quantity: request.quantity,
    equipment: { family: request.family, manufacturer: request.manufacturer, model: request.model, variant: request.variant },
    roomPath: await roomPath(tx, request.roomId),
    today: input.today,
  };
  return { input, hash, context };
}

export interface StoredEvaluation {
  id: string;
  seq: number;
  engineVersion: string;
  inputsHash: string;
  result: EvaluationResult;
  context: EvaluationContext;
  createdAt: Date;
  createdByName: string;
}

export function latestEvaluation(tx: Tx, requestId: string) {
  return tx.one<StoredEvaluation>(
    `SELECT e.id, e.seq, e.engine_version AS "engineVersion", e.inputs_hash AS "inputsHash", e.result, e.context,
            e.created_at AS "createdAt", u.name AS "createdByName"
       FROM evaluations e JOIN users u ON u.id = e.created_by WHERE e.request_id = $1 ORDER BY e.seq DESC LIMIT 1`, [requestId]);
}

/** Desatualizada quando entradas mudaram ou quando o tempo (validade) mudou algum estado. */
export async function isStale(tx: Tx, requestId: string, evaluation: StoredEvaluation): Promise<boolean> {
  const current = await prepare(tx, requestId);
  if (current.hash !== evaluation.inputsHash) return true;
  const signature = (r: EvaluationResult) => r.findings.map((f) => `${f.attributeKey}:${f.status}`).sort().join(',');
  return signature(evaluate(current.input)) !== signature(evaluation.result);
}
