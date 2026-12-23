/**
 * Motor determinístico de comparação. Função pura: sem banco, sem rede, sem IA.
 * Regra central: ausência, dúvida ou evidência insuficiente nunca resulta em "consistente".
 */
import { attribute, CHECKLISTS, type Attribute, type Domain, type Family, type Method, type Operator } from '../shared/catalog.js';
import type { Criticality, FindingStatus, PendingKind } from '../shared/labels.js';
import { toBase } from '../shared/units.js';

export const ENGINE_VERSION = '1.0.0';

export type Value = number | boolean | string | string[] | null;

export interface RequirementInput {
  id: string;
  attributeKey: string;
  operator: Operator;
  value: Value;
  valueMax: number | null;
  unit: string | null;
  tolerancePct: number | null;
  condition: string | null;
  conditionResolved: boolean;
  /** Variante a que a fonte se refere, quando declarada. */
  variant: string | null;
  criticality: Criticality;
  status: 'approved' | 'candidate';
  justification: string | null;
  version: number;
  source: { documentTitle: string | null; versionLabel: string | null; page: number | null; quote: string | null };
  approval?: { name: string; registration: string; at: string } | null;
}

export interface ObservationInput {
  id: string;
  attributeKey: string;
  value: Value;
  unit: string | null;
  method: Method;
  /** AAAA-MM-DD */
  observedAt: string;
  validUntil: string | null;
  verified: boolean;
  source: { evidenceTitle: string | null; recordedBy: string | null; verifiedBy: string | null; notes: string | null };
}

export interface EvaluationInput {
  family: Family;
  modelVariant: string | null;
  requirements: RequirementInput[];
  observations: ObservationInput[];
  /** AAAA-MM-DD */
  today: string;
}

export interface Finding {
  attributeKey: string;
  label: string;
  domain: Domain;
  status: FindingStatus;
  criticality: Criticality;
  blocking: boolean;
  explanation: string;
  alerts: string[];
  pendingKind: PendingKind | null;
  action: string | null;
  requirements: RequirementInput[];
  observations: ObservationInput[];
}

export interface EvaluationSummary {
  total: number;
  applicable: number;
  counts: Record<FindingStatus, number>;
  blocking: number;
  headline: string;
}

export interface EvaluationResult {
  engineVersion: string;
  findings: Finding[];
  summary: EvaluationSummary;
}

type Outcome = 'pass' | 'fail' | 'indeterminate';

const EPS = 1e-9;
const le = (a: number, b: number) => a <= b + EPS * Math.max(1, Math.abs(a), Math.abs(b));
const same = (a: number, b: number) => le(a, b) && le(b, a);
const norm = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase().replace(/\s+/g, ' ');

/** Intervalo numérico na unidade base. */
interface Interval { min: number; max: number; ref: string }

function interval(req: RequirementInput, attr: Attribute): Interval | null {
  if (!attr.unitFamily || typeof req.value !== 'number' || !req.unit) return null;
  const a = toBase(req.value, attr.unitFamily, req.unit);
  if (!a) return null;
  switch (req.operator) {
    case 'gte': return { min: a.value, max: Infinity, ref: a.ref };
    case 'lte': return { min: -Infinity, max: a.value, ref: a.ref };
    case 'eq': {
      // A tolerância é aplicada sobre o valor declarado, na unidade da fonte.
      const delta = Math.abs(req.value) * ((req.tolerancePct ?? 0) / 100);
      const lo = toBase(req.value - delta, attr.unitFamily, req.unit)!;
      const hi = toBase(req.value + delta, attr.unitFamily, req.unit)!;
      return { min: lo.value, max: hi.value, ref: a.ref };
    }
    case 'range': {
      if (req.valueMax === null) return null;
      const b = toBase(req.valueMax, attr.unitFamily, req.unit);
      if (!b || b.value < a.value) return null;
      return { min: a.value, max: b.value, ref: a.ref };
    }
    default: return null;
  }
}

function compare(req: RequirementInput, obs: ObservationInput, attr: Attribute): Outcome {
  if (obs.value === null) return 'indeterminate';
  if (attr.type === 'boolean') {
    if (req.operator !== 'exige' || typeof obs.value !== 'boolean') return 'indeterminate';
    return obs.value ? 'pass' : 'fail';
  }
  if (attr.type === 'enum') {
    const allowed = Array.isArray(req.value) ? req.value : typeof req.value === 'string' ? [req.value] : [];
    if (!allowed.length || typeof obs.value !== 'string') return 'indeterminate';
    return allowed.map(norm).includes(norm(obs.value)) ? 'pass' : 'fail';
  }
  const range = interval(req, attr);
  if (!range || typeof obs.value !== 'number' || !obs.unit) return 'indeterminate';
  const measured = toBase(obs.value, attr.unitFamily!, obs.unit);
  // Pressão manométrica e absoluta não se comparam sem referência atmosférica.
  if (!measured || measured.ref !== range.ref) return 'indeterminate';
  return le(range.min, measured.value) && le(measured.value, range.max) ? 'pass' : 'fail';
}

/** Verdadeiro quando duas exigências aprovadas divergem entre si. */
function disagree(a: RequirementInput, b: RequirementInput, attr: Attribute): boolean {
  if (attr.type === 'boolean') return false;
  if (attr.type === 'enum') {
    const set = (r: RequirementInput) => (Array.isArray(r.value) ? r.value : [String(r.value)]).map(norm).sort().join('|');
    return set(a) !== set(b);
  }
  const x = interval(a, attr);
  const y = interval(b, attr);
  if (!x || !y || x.ref !== y.ref) return true;
  const eq = (p: number, q: number) => (p === q ? true : same(p, q));
  if (a.operator === b.operator) return !(eq(x.min, y.min) && eq(x.max, y.max));
  // Operadores diferentes (ex.: mínimo e máximo) conflitam se não houver valor que atenda ambos.
  if (!le(Math.max(x.min, y.min), Math.min(x.max, y.max))) return true;
  // Um mínimo e um máximo se complementam; os demais pares são fontes em desacordo.
  return !((a.operator === 'gte' && b.operator === 'lte') || (a.operator === 'lte' && b.operator === 'gte'));
}

function signature(r: RequirementInput): string {
  return JSON.stringify([r.operator, r.value, r.valueMax, r.unit, r.tolerancePct]);
}

const RANK: Record<Criticality, number> = { critica: 3, a_definir: 2, alta: 1, media: 0 };
const highest = (reqs: RequirementInput[]): Criticality =>
  reqs.reduce<Criticality | null>((acc, r) => (acc === null || RANK[r.criticality] > RANK[acc] ? r.criticality : acc), null) ?? 'a_definir';

function finding(
  attr: Attribute, status: FindingStatus, criticality: Criticality, explanation: string,
  pendingKind: PendingKind | null, reqs: RequirementInput[], obs: ObservationInput[], alerts: string[] = [],
): Finding {
  const open = status !== 'consistente' && status !== 'nao_aplicavel';
  return {
    attributeKey: attr.key, label: attr.label, domain: attr.domain, status, criticality,
    blocking: open && (criticality === 'critica' || criticality === 'a_definir'),
    explanation, alerts,
    pendingKind: open ? pendingKind : null,
    action: open ? attr.action : null,
    requirements: reqs, observations: obs,
  };
}

function evaluateAttribute(attr: Attribute, input: EvaluationInput): Finding {
  const reqs = input.requirements.filter((r) => r.attributeKey === attr.key);
  const approved = reqs.filter((r) => r.status === 'approved');
  const candidates = reqs.filter((r) => r.status === 'candidate');
  const waivers = approved.filter((r) => r.operator === 'nao_aplicavel');
  const real = approved.filter((r) => r.operator !== 'nao_aplicavel');
  const observations = input.observations.filter((o) => o.attributeKey === attr.key);
  const crit = highest(real.length ? real : approved);
  const make = (s: FindingStatus, text: string, kind: PendingKind | null, alerts: string[] = [], c: Criticality = crit) =>
    finding(attr, s, c, text, kind, reqs, observations, alerts);

  if (waivers.length && !real.length) {
    if (candidates.some((r) => r.operator !== 'nao_aplicavel')) {
      return make('desconhecido', 'Há dispensa registrada, mas existe requisito candidato aguardando revisão.', 'confirmacao', [], 'a_definir');
    }
    return make('nao_aplicavel', `Marcado como não aplicável: ${waivers[0]!.justification ?? 'sem justificativa registrada'}`, null);
  }
  if (waivers.length) {
    return make('conflitante', 'O item tem ao mesmo tempo um requisito aprovado e uma dispensa. Rejeite um deles.', 'confirmacao');
  }
  if (!real.length) {
    return make(
      'desconhecido',
      candidates.length
        ? `Há ${candidates.length} requisito(s) candidato(s) aguardando revisão por profissional habilitado.`
        : 'Nenhum requisito foi levantado para este item. A ausência nos documentos não significa que não exista exigência.',
      candidates.length ? 'confirmacao' : 'documento',
    );
  }
  for (let i = 0; i < real.length; i++) {
    for (let j = i + 1; j < real.length; j++) {
      if (disagree(real[i]!, real[j]!, attr)) {
        return make('conflitante', 'As fontes aprovadas trazem exigências diferentes. Defina qual vale para esta configuração.', 'confirmacao');
      }
    }
  }
  const otherVariant = real.find((r) => r.variant && norm(r.variant) !== norm(input.modelVariant ?? ''));
  if (otherVariant) {
    return make('desconhecido', `A fonte se refere à variante "${otherVariant.variant}", diferente da configuração avaliada.`, 'documento');
  }
  const conditional = real.find((r) => r.condition && !r.conditionResolved);
  if (conditional) {
    return make('desconhecido', `O requisito depende de uma condição ainda não confirmada: "${conditional.condition}".`, 'confirmacao');
  }
  const known = new Set(real.map(signature));
  if (candidates.some((c) => !known.has(signature(c)))) {
    return make('desconhecido', 'Há requisito candidato com valor diferente do aprovado, aguardando revisão.', 'confirmacao');
  }
  if (!observations.length) {
    return make('desconhecido', 'Não há observação deste item na sala de destino.', 'visita');
  }

  const expired = (o: ObservationInput) => o.validUntil !== null && o.validUntil < input.today;
  const accepted = (o: ObservationInput) => o.method !== 'foto' && attr.methods.includes(o.method);
  const usable = observations.filter((o) => o.verified && accepted(o) && !expired(o));
  const stale = observations.filter((o) => o.verified && accepted(o) && expired(o));
  const weak = observations.filter((o) => !usable.includes(o) && !expired(o));
  const outcome = (o: ObservationInput): Outcome => {
    const results = real.map((r) => compare(r, o, attr));
    if (results.includes('fail')) return 'fail';
    return results.includes('indeterminate') ? 'indeterminate' : 'pass';
  };
  const weakFails = weak.some((o) => outcome(o) === 'fail');

  if (!usable.length) {
    const alerts = weakFails ? ['Uma observação ainda não comprovada indica possível divergência.'] : [];
    if (stale.length) {
      return make('evidencia_vencida', 'A única evidência aceita está vencida. Refaça a verificação.', 'visita', alerts);
    }
    const onlyPhotos = observations.every((o) => o.method === 'foto');
    const badMethod = observations.every((o) => !accepted(o));
    return make(
      'desconhecido',
      onlyPhotos
        ? 'Há apenas fotografia. Foto serve como triagem visual e não substitui medição, projeto ou laudo.'
        : badMethod
          ? 'O método de verificação registrado não é suficiente para este item.'
          : 'A observação ainda não foi verificada por profissional habilitado.',
      onlyPhotos || badMethod ? 'visita' : 'confirmacao',
      alerts,
    );
  }

  const results = usable.map(outcome);
  if (results.includes('pass') && results.includes('fail')) {
    return make('conflitante', 'Observações verificadas da sala se contradizem quanto ao atendimento.', 'visita');
  }
  if (results.includes('fail')) {
    return make('divergente', 'A condição verificada na sala não atende ao requisito aprovado.', 'obra');
  }
  if (results.includes('indeterminate')) {
    return make('desconhecido', 'As unidades ou o formato não permitem comparação segura (sem conversão presumida).', 'confirmacao');
  }
  if (weakFails) {
    return make('conflitante', 'A evidência verificada atende, mas há observação mais fraca indicando o contrário.', 'visita');
  }
  return make('consistente', 'A condição verificada atende ao requisito aprovado.', null);
}

const ORDER: FindingStatus[] = ['divergente', 'conflitante', 'desconhecido', 'evidencia_vencida', 'consistente', 'nao_aplicavel'];

export function evaluate(input: EvaluationInput): EvaluationResult {
  const keys = new Set([...CHECKLISTS[input.family], ...input.requirements.map((r) => r.attributeKey)]);
  const findings = [...keys]
    .flatMap((key) => {
      const attr = attribute(key);
      return attr ? [evaluateAttribute(attr, input)] : [];
    })
    .sort((a, b) => Number(b.blocking) - Number(a.blocking) || ORDER.indexOf(a.status) - ORDER.indexOf(b.status));

  const counts = Object.fromEntries(ORDER.map((s) => [s, 0])) as Record<FindingStatus, number>;
  for (const f of findings) counts[f.status]++;
  const applicable = findings.length - counts.nao_aplicavel;
  const blocking = findings.filter((f) => f.blocking).length;
  const open = applicable - counts.consistente;
  // "A definir" também impede, mas não pode ser apresentado como crítico.
  const critical = findings.filter((f) => f.blocking && f.criticality === 'critica').length;
  const headline = blocking
    ? `${blocking} item(ns) impedem a conclusão: ${critical} crítico(s) e ${blocking - critical} com criticidade a definir.`
    : open
      ? `Nenhum item impede a conclusão; ${open} ainda com pendência.`
      : `Sem divergências nas evidências revisadas (${counts.consistente} de ${applicable} itens aplicáveis).`;

  return { engineVersion: ENGINE_VERSION, findings, summary: { total: findings.length, applicable, counts, blocking, headline } };
}
