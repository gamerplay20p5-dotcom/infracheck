/**
 * Extrator local por padrões. Não usa IA nem envia dados para fora. É propositalmente
 * conservador: cobre frases diretas e não substitui a leitura do documento.
 */
import { CHECKLISTS, type Family, type Operator } from '../../shared/catalog.js';
import { parseNumber } from '../../shared/units.js';
import type { Candidate, Extraction } from './types.js';

const NUM = String.raw`(\d+(?:[.,]\d+)*)`;

interface NumericRule {
  key: string;
  keyword: RegExp;
  units: [RegExp, string][];
  operator: Operator;
  /** Exige que a linha também trate de espaço exigido, não da medida do aparelho. */
  context?: RegExp;
}

const LENGTH: [RegExp, string][] = [[/mm\b/, 'mm'], [/cm\b/, 'cm'], [/m\b(?![²³/])/, 'm']];
const PRESSURE: [RegExp, string][] = [[/kpa\b/, 'kPa(g)'], [/psi\b/, 'psi(g)'], [/bar\b/, 'bar(g)'], [/kgf\/cm(?:²|2)/, 'kgf/cm²(g)']];
const TEMP: [RegExp, string][] = [[/(?:°|º)\s?c\b/, '°C'], [/(?:°|º)\s?f\b/, '°F']];
const SPACE_CONTEXT = /m[ií]nim|livre|espa[cç]o|[aá]rea|necess[aá]ri|requer|clearance|required|minimum/;

const NUMERIC: NumericRule[] = [
  { key: 'energia.tensao', keyword: /tens[aã]o|alimenta[cç][aã]o el[eé]trica|voltagem|voltage/, units: [[/v(?:ac|ca|olts?)?\b(?!a)/, 'V']], operator: 'eq' },
  { key: 'energia.frequencia', keyword: /frequ[eê]ncia|frequency|hz\b/, units: [[/hz\b/, 'Hz']], operator: 'eq' },
  { key: 'energia.corrente_disponivel', keyword: /corrente|disjuntor|current|breaker/, units: [[/a\b|amp[eè]res?/, 'A']], operator: 'gte' },
  { key: 'energia.potencia_aparente', keyword: /pot[eê]ncia|consumo|power/, units: [[/kva\b/, 'kVA'], [/va\b/, 'VA']], operator: 'gte' },
  { key: 'energia.potencia_ativa', keyword: /pot[eê]ncia|consumo|power/, units: [[/kw\b/, 'kW']], operator: 'gte' },
  { key: 'espaco.largura_livre', keyword: /largura|width/, context: SPACE_CONTEXT, units: LENGTH, operator: 'gte' },
  { key: 'espaco.profundidade_livre', keyword: /profundidade|depth/, context: SPACE_CONTEXT, units: LENGTH, operator: 'gte' },
  { key: 'espaco.altura_livre', keyword: /altura|p[eé][ -]direito|height/, context: SPACE_CONTEXT, units: LENGTH, operator: 'gte' },
  { key: 'acesso.largura_rota', keyword: /porta|passagem|corredor|rota|doorway/, context: /largura|v[aã]o|width|m[ií]nim/, units: LENGTH, operator: 'gte' },
  { key: 'estrutura.capacidade_distribuida', keyword: /carga (distribu[ií]da|no piso|do piso)|floor load|sobrecarga/, units: [[/kgf?\/m(?:²|2)/, 'kgf/m²'], [/kn\/m(?:²|2)/, 'kN/m²']], operator: 'gte' },
  { key: 'hvac.temperatura', keyword: /temperatura ambiente|ambient temperature|temperatura de opera[cç][aã]o/, units: TEMP, operator: 'range' },
  { key: 'hvac.umidade', keyword: /umidade|humidity/, units: [[/%/, '%']], operator: 'range' },
  { key: 'hvac.capacidade_termica', keyword: /dissipa[cç][aã]o|carga t[eé]rmica|calor|heat/, units: [[/btu(?:\/h)?/, 'BTU/h'], [/kcal\/h/, 'kcal/h'], [/kw\b/, 'kW'], [/w\b/, 'W']], operator: 'gte' },
  { key: 'agua.pressao', keyword: /press[aã]o.{0,20}[aá]gua|[aá]gua.{0,40}press[aã]o|water pressure/, units: PRESSURE, operator: 'range' },
  { key: 'agua.condutividade', keyword: /condutividade|conductivity/, units: [[/(?:µ|μ|u)s\/cm/, 'µS/cm'], [/ms\/cm/, 'mS/cm']], operator: 'lte' },
  { key: 'agua.dureza', keyword: /dureza|hardness/, units: [[/mg\/l|ppm/, 'mg/L CaCO3']], operator: 'lte' },
  { key: 'vapor.pressao', keyword: /press[aã]o.{0,20}vapor|vapor.{0,40}press[aã]o|steam pressure/, units: PRESSURE, operator: 'range' },
  { key: 'gases.pressao_ar', keyword: /ar comprimido|compressed air/, units: PRESSURE, operator: 'range' },
  { key: 'drenagem.temperatura_suportada', keyword: /dreno|drenagem|descarte|esgoto|drain/, units: TEMP, operator: 'gte' },
];

const DEMAND = /requer|necess[aá]ri|obrigat[oó]ri|exige|dever[aá]?|prever|require|must|shall/;
const NEGATION = /\bn[aã]o\b|dispensa|sem necessidade|not required|optional|opcional/;

const PRESENCE: [string, RegExp][] = [
  ['drenagem.ponto', /ponto de (dreno|drenagem|esgoto)|ralo|drain (connection|point)/],
  ['agua.ponto', /ponto de [aá]gua|alimenta[cç][aã]o de [aá]gua|water (supply|connection)/],
  ['gases.ar_comprimido', /ar comprimido|compressed air/],
  ['vapor.disponivel', /rede de vapor|vapor da rede|steam supply/],
  ['hvac.exaustao', /exaust[aã]o|coifa|exhaust/],
  ['ti.ponto_rede', /ponto de rede|rede ethernet|conex[aã]o de rede|network (connection|port)/],
  ['energia.aterramento', /aterramento|grounding|earthing/],
  ['energia.emergencia', /nobreak|no-break|circuito de emerg[eê]ncia|ups\b/],
];

const PHASES: [RegExp, string][] = [[/trif[aá]sic|three[- ]phase|3 ?f(ases)?\b/, 'trifasico'], [/bif[aá]sic/, 'bifasico'], [/monof[aá]sic|single[- ]phase/, 'monofasico']];

function numeric(rule: NumericRule, line: string): Pick<Candidate, 'operator' | 'value' | 'valueMax' | 'unit'> | null {
  const start = line.search(rule.keyword);
  if (start < 0 || (rule.context && !rule.context.test(line))) return null;
  for (const [unitPattern, unit] of rule.units) {
    const u = `(?:${unitPattern.source})`;
    const range = new RegExp(`${NUM}\\s*(?:${u})?\\s*(?:a|até|and|to|e|-|–|~)\\s*${NUM}\\s*${u}`).exec(line);
    if (range && rule.operator === 'range') {
      const [lo, hi] = [parseNumber(range[1]!), parseNumber(range[2]!)];
      if (lo !== null && hi !== null && hi >= lo) return { operator: 'range', value: lo, valueMax: hi, unit };
    }
    const matches = [...line.matchAll(new RegExp(`${NUM}\\s*${u}`, 'g'))];
    // Mais de um valor com a mesma unidade é ambíguo (ex.: 220/380 V): fica para o revisor.
    if (matches.length !== 1 || /\d\s*\/\s*\d/.test(line.slice(Math.max(0, matches[0]!.index - 6), matches[0]!.index + 4))) continue;
    const value = parseNumber(matches[0]![1]!);
    if (value === null) continue;
    let operator = rule.operator;
    if (/m[aá]xim|at[eé]\s|inferior a|maximum|not exceed/.test(line)) operator = 'lte';
    else if (/m[ií]nim|pelo menos|superior a|minimum|at least/.test(line)) operator = 'gte';
    else if (operator === 'range') continue;
    return { operator, value, valueMax: null, unit };
  }
  return null;
}

export function extractByPattern(pages: string[], family: Family): Extraction {
  const relevant = new Set(CHECKLISTS[family]);
  const candidates: Candidate[] = [];
  const seen = new Set<string>();
  const add = (c: Candidate) => {
    const key = JSON.stringify([c.attributeKey, c.operator, c.value, c.valueMax, c.unit]);
    if (!seen.has(key)) {
      seen.add(key);
      candidates.push(c);
    }
  };
  pages.forEach((content, i) => {
    for (const raw of content.split(/\n+/)) {
      const quote = raw.trim();
      if (quote.length < 8 || quote.length > 400) continue;
      const line = quote.toLowerCase();
      const base = { condition: null, variant: null, page: i + 1, quote };
      for (const rule of NUMERIC) {
        const hit = numeric(rule, line);
        if (hit) add({ attributeKey: rule.key, ...hit, ...base });
      }
      if (/aliment|tens[aã]o|el[eé]tric|power supply/.test(line)) {
        const phases = PHASES.filter(([p]) => p.test(line)).map(([, v]) => v);
        if (phases.length) add({ attributeKey: 'energia.fases', operator: 'in', value: phases, valueMax: null, unit: null, ...base });
      }
      if (DEMAND.test(line) && !NEGATION.test(line)) {
        for (const [key, pattern] of PRESENCE) {
          if (relevant.has(key) && pattern.test(line)) add({ attributeKey: key, operator: 'exige', value: true, valueMax: null, unit: null, ...base });
        }
      }
    }
  });
  return {
    candidates,
    messages: ['Extração local por padrões: cobre apenas frases diretas. Leia o documento e complete manualmente o que faltar.'],
  };
}
