import { attribute, type Operator } from './catalog.js';

const OPTION_LABELS: Record<string, string> = { monofasico: 'monofásico', bifasico: 'bifásico', trifasico: 'trifásico' };
export const optionLabel = (v: string) => OPTION_LABELS[v] ?? v;

export const formatNumber = (n: number) => n.toLocaleString('pt-BR', { maximumFractionDigits: 3 });
export const formatMoney = (n: number) => n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
export function formatDate(value: string | null | undefined): string {
  if (!value) return '—';
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value.split('-').reverse().join('/');
  return new Date(value).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });
}

export function formatValue(value: unknown, unit: string | null | undefined): string {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'boolean') return value ? 'Sim' : 'Não';
  if (typeof value === 'number') return `${formatNumber(value)}${unit ? ` ${unit}` : ''}`;
  if (Array.isArray(value)) return value.map((v) => optionLabel(String(v))).join(' ou ');
  return optionLabel(String(value));
}

export interface RequirementLike {
  attributeKey: string;
  operator: Operator;
  value: unknown;
  valueMax: number | null;
  unit: string | null;
  tolerancePct: number | null;
}

export function describeRequirement(r: RequirementLike): string {
  switch (r.operator) {
    case 'nao_aplicavel': return 'Não se aplica';
    case 'exige': return 'Deve existir';
    case 'gte': return `No mínimo ${formatValue(r.value, r.unit)}`;
    case 'lte': return `No máximo ${formatValue(r.value, r.unit)}`;
    case 'range': return `De ${formatValue(r.value, null)} a ${formatValue(r.valueMax, r.unit)}`;
    case 'eq': return `${formatValue(r.value, r.unit)}${r.tolerancePct ? ` (tolerância ${formatNumber(r.tolerancePct)}%)` : ''}`;
    case 'in': return formatValue(r.value, null);
    default: return attribute(r.attributeKey)?.label ?? '';
  }
}
