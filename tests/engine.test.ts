import { describe, expect, it } from 'vitest';
import { evaluate, type EvaluationInput, type ObservationInput, type RequirementInput } from '../src/engine/evaluate.js';
import { parseNumber, toBase } from '../src/shared/units.js';

let n = 0;
const req = (over: Partial<RequirementInput> = {}): RequirementInput => ({
  id: `r${++n}`, attributeKey: 'energia.tensao', operator: 'eq', value: 380, valueMax: null, unit: 'V',
  tolerancePct: null, condition: null, conditionResolved: false, variant: null, criticality: 'critica',
  status: 'approved', justification: null, version: 1,
  source: { documentTitle: 'Manual sintético', versionLabel: 'demo', page: 1, quote: null }, ...over,
});
const obs = (over: Partial<ObservationInput> = {}): ObservationInput => ({
  id: `o${++n}`, attributeKey: 'energia.tensao', value: 380, unit: 'V', method: 'medicao',
  observedAt: '2026-01-01', validUntil: null, verified: true,
  source: { evidenceTitle: null, recordedBy: null, verifiedBy: null, notes: null }, ...over,
});
const run = (requirements: RequirementInput[], observations: ObservationInput[], over: Partial<EvaluationInput> = {}) =>
  evaluate({ family: 'autoclave', modelVariant: 'A', requirements, observations, today: '2026-06-01', ...over });
const find = (result: ReturnType<typeof evaluate>, key = 'energia.tensao') =>
  result.findings.find((f) => f.attributeKey === key)!;

describe('os seis estados', () => {
  it('consistente exige requisito aprovado e observação verificada', () => {
    expect(find(run([req()], [obs()])).status).toBe('consistente');
  });
  it('divergente', () => {
    const f = find(run([req()], [obs({ value: 220 })]));
    expect(f.status).toBe('divergente');
    expect(f.blocking).toBe(true);
    expect(f.action).toMatch(/elétrica/);
  });
  it('desconhecido sem requisito, sem observação ou sem verificação', () => {
    expect(find(run([], [obs()])).status).toBe('desconhecido');
    expect(find(run([req()], [])).status).toBe('desconhecido');
    expect(find(run([req()], [obs({ verified: false })])).status).toBe('desconhecido');
    expect(find(run([req({ status: 'candidate' })], [obs()])).status).toBe('desconhecido');
  });
  it('conflitante entre fontes aprovadas', () => {
    expect(find(run([req(), req({ value: 220 })], [obs()])).status).toBe('conflitante');
  });
  it('conflitante entre observações', () => {
    expect(find(run([req()], [obs(), obs({ value: 220 })])).status).toBe('conflitante');
  });
  it('conflitante quando observação fraca contradiz a verificada', () => {
    expect(find(run([req()], [obs(), obs({ value: 220, verified: false })])).status).toBe('conflitante');
  });
  it('evidência vencida', () => {
    expect(find(run([req()], [obs({ validUntil: '2026-05-31' })])).status).toBe('evidencia_vencida');
  });
  it('não aplicável somente com dispensa aprovada', () => {
    const waiver = req({ operator: 'nao_aplicavel', value: null, unit: null, justification: 'Gerador de vapor integrado' });
    const f = find(run([waiver], []));
    expect(f.status).toBe('nao_aplicavel');
    expect(f.blocking).toBe(false);
    expect(find(run([{ ...waiver, status: 'candidate' }], [])).status).toBe('desconhecido');
  });
});

describe('nada passa em branco', () => {
  it('todo item do checklist aparece como desconhecido e bloqueante quando nada foi levantado', () => {
    const r = run([], []);
    expect(r.findings.length).toBeGreaterThan(10);
    expect(r.findings.every((f) => f.status === 'desconhecido' && f.blocking)).toBe(true);
    expect(r.summary.headline).toMatch(/impedem a conclusão/);
  });
  it('nunca usa as palavras aprovado ou compatível', () => {
    const r = run([req()], [obs()]);
    expect(r.summary.headline.toLowerCase()).not.toMatch(/aprovado|compat/);
  });
});

describe('evidência insuficiente', () => {
  it('foto nunca comprova', () => {
    const f = find(run([req()], [obs({ method: 'foto' })]));
    expect(f.status).toBe('desconhecido');
    expect(f.explanation).toMatch(/Foto/);
  });
  it('inspeção visual e declaração não comprovam tensão', () => {
    expect(find(run([req()], [obs({ method: 'inspecao_visual' })])).status).toBe('desconhecido');
    expect(find(run([req()], [obs({ method: 'declaracao' })])).status).toBe('desconhecido');
  });
  it('variante diferente resulta em desconhecido', () => {
    expect(find(run([req({ variant: 'B' })], [obs()])).status).toBe('desconhecido');
    expect(find(run([req({ variant: 'a' })], [obs()])).status).toBe('consistente');
  });
  it('condição não resolvida resulta em desconhecido', () => {
    expect(find(run([req({ condition: 'modelo com bomba' })], [obs()])).status).toBe('desconhecido');
    expect(find(run([req({ condition: 'modelo com bomba', conditionResolved: true })], [obs()])).status).toBe('consistente');
  });
  it('candidato com valor diferente suspende o consistente', () => {
    expect(find(run([req(), req({ value: 220, status: 'candidate' })], [obs()])).status).toBe('desconhecido');
  });
});

describe('armadilhas de unidade', () => {
  const length = (rv: number, ru: string, ov: number, ou: string) =>
    find(run(
      [req({ attributeKey: 'espaco.largura_livre', operator: 'gte', value: rv, unit: ru })],
      [obs({ attributeKey: 'espaco.largura_livre', value: ov, unit: ou })],
    ), 'espaco.largura_livre').status;

  it('converte mm, cm e m', () => {
    expect(length(900, 'mm', 90, 'cm')).toBe('consistente');
    expect(length(900, 'mm', 0.82, 'm')).toBe('divergente');
  });
  it('unidade inválida não vira consistente', () => {
    expect(length(900, 'mm', 90, 'kg')).toBe('desconhecido');
  });
  it('kW e kVA não se convertem', () => {
    const f = find(run(
      [req({ attributeKey: 'energia.potencia_aparente', operator: 'gte', value: 10, unit: 'kVA' })],
      [obs({ attributeKey: 'energia.potencia_aparente', value: 50, unit: 'kW' })],
    ), 'energia.potencia_aparente');
    expect(f.status).toBe('desconhecido');
  });
  it('pressão manométrica e absoluta não se comparam', () => {
    const f = find(run(
      [req({ attributeKey: 'agua.pressao', operator: 'range', value: 200, valueMax: 500, unit: 'kPa(g)' })],
      [obs({ attributeKey: 'agua.pressao', value: 300, unit: 'kPa(abs)' })],
    ), 'agua.pressao');
    expect(f.status).toBe('desconhecido');
  });
  it('trata o deslocamento entre °C e °F', () => {
    expect(toBase(212, 'temperature', '°F')!.value).toBeCloseTo(100, 6);
    const f = find(run(
      [req({ attributeKey: 'hvac.temperatura', operator: 'range', value: 15, valueMax: 30, unit: '°C' })],
      [obs({ attributeKey: 'hvac.temperatura', value: 72, unit: '°F' })],
    ), 'hvac.temperatura');
    expect(f.status).toBe('consistente');
  });
  it('tolerância e limites inclusivos', () => {
    expect(find(run([req({ tolerancePct: 10 })], [obs({ value: 400 })])).status).toBe('consistente');
    expect(find(run([req({ tolerancePct: 10 })], [obs({ value: 420 })])).status).toBe('divergente');
    expect(find(run([req()], [obs({ value: 0.38, unit: 'kV' })])).status).toBe('consistente');
  });
  it('enum compara sem acento e caixa', () => {
    const f = find(run(
      [req({ attributeKey: 'energia.fases', operator: 'in', value: ['trifasico'], unit: null })],
      [obs({ attributeKey: 'energia.fases', value: 'Trifásico', unit: null })],
    ), 'energia.fases');
    expect(f.status).toBe('consistente');
  });
  it('mínimo e máximo se complementam', () => {
    const rs = [
      req({ attributeKey: 'agua.dureza', operator: 'gte', value: 5, unit: 'mg/L CaCO3' }),
      req({ attributeKey: 'agua.dureza', operator: 'lte', value: 50, unit: 'mg/L CaCO3' }),
    ];
    const at = (value: number) => find(run(rs, [obs({ attributeKey: 'agua.dureza', value, unit: 'mg/L CaCO3', method: 'laudo' })]), 'agua.dureza').status;
    expect(at(20)).toBe('consistente');
    expect(at(80)).toBe('divergente');
  });
  it('lê números brasileiros e internacionais', () => {
    expect(parseNumber('1.200,5')).toBe(1200.5);
    expect(parseNumber('1,200.5')).toBe(1200.5);
    expect(parseNumber('1.200')).toBe(1200);
    expect(parseNumber('2.5')).toBe(2.5);
    expect(parseNumber('abc')).toBeNull();
  });
});
