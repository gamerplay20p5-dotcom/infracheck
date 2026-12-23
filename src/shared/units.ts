/**
 * Conversão de unidades. Cada família só converte entre unidades dimensionalmente
 * compatíveis; qualquer outra combinação devolve null (o motor trata como desconhecido).
 */
export type UnitFamily =
  | 'length' | 'mass' | 'surface_load' | 'voltage' | 'current' | 'frequency'
  | 'active_power' | 'apparent_power' | 'thermal_power' | 'temperature' | 'humidity'
  | 'pressure' | 'water_flow' | 'air_flow' | 'hardness' | 'conductivity';

interface UnitDef {
  factor: number;
  offset?: number;
  /** Referência de pressão: manométrica ou absoluta. Não se convertem entre si. */
  ref?: 'g' | 'a';
  aliases?: string[];
}

export const UNIT_FAMILIES: Record<UnitFamily, Record<string, UnitDef>> = {
  length: {
    mm: { factor: 0.001, aliases: ['milimetros', 'milimetro'] },
    cm: { factor: 0.01, aliases: ['centimetros', 'centimetro'] },
    m: { factor: 1, aliases: ['metros', 'metro'] },
    pol: { factor: 0.0254, aliases: ['polegadas', 'polegada', 'in', 'inch', 'inches', '"'] },
  },
  mass: {
    kg: { factor: 1, aliases: ['quilos', 'quilogramas'] },
    t: { factor: 1000, aliases: ['toneladas', 'tonelada'] },
    lb: { factor: 0.45359237, aliases: ['lbs', 'libras'] },
  },
  surface_load: {
    'kgf/m²': { factor: 9.80665, aliases: ['kgf/m2', 'kg/m2', 'kg/m²'] },
    'kN/m²': { factor: 1000, aliases: ['kn/m2', 'kpa (carga)'] },
  },
  voltage: {
    V: { factor: 1, aliases: ['volts', 'volt', 'vac', 'v~', 'vca'] },
    kV: { factor: 1000 },
  },
  current: { A: { factor: 1, aliases: ['amperes', 'ampere', 'amps'] } },
  frequency: { Hz: { factor: 1, aliases: ['hertz'] } },
  active_power: { W: { factor: 1, aliases: ['watts'] }, kW: { factor: 1000 } },
  apparent_power: { VA: { factor: 1 }, kVA: { factor: 1000 } },
  thermal_power: {
    W: { factor: 1 },
    kW: { factor: 1000 },
    'BTU/h': { factor: 0.29307107, aliases: ['btu/hr', 'btuh', 'btu'] },
    'kcal/h': { factor: 1.163 },
    TR: { factor: 3516.852842 },
  },
  temperature: {
    '°C': { factor: 1, aliases: ['ºc', 'oc', 'celsius', 'c'] },
    '°F': { factor: 5 / 9, offset: -160 / 9, aliases: ['ºf', 'fahrenheit', 'f'] },
  },
  humidity: { '%': { factor: 1, aliases: ['% ur', '%ur', '% rh'] } },
  pressure: {
    'kPa(g)': { factor: 1, ref: 'g', aliases: ['kpag'] },
    'bar(g)': { factor: 100, ref: 'g', aliases: ['barg'] },
    'psi(g)': { factor: 6.894757, ref: 'g', aliases: ['psig'] },
    'kgf/cm²(g)': { factor: 98.0665, ref: 'g', aliases: ['kgf/cm2(g)', 'kg/cm2(g)'] },
    'kPa(abs)': { factor: 1, ref: 'a', aliases: ['kpaa'] },
    'bar(abs)': { factor: 100, ref: 'a', aliases: ['bara'] },
  },
  water_flow: {
    'L/min': { factor: 1, aliases: ['lpm'] },
    'L/h': { factor: 1 / 60 },
    'm³/h': { factor: 1000 / 60, aliases: ['m3/h'] },
  },
  air_flow: {
    'm³/h': { factor: 1, aliases: ['m3/h'] },
    'L/s': { factor: 3.6 },
    cfm: { factor: 1.69901082 },
  },
  hardness: { 'mg/L CaCO3': { factor: 1, aliases: ['ppm caco3', 'mg/l'] } },
  conductivity: {
    'µS/cm': { factor: 1, aliases: ['us/cm', 'μs/cm'] },
    'mS/cm': { factor: 1000 },
  },
};

export function unitsOf(family: UnitFamily): string[] {
  return Object.keys(UNIT_FAMILIES[family]);
}

export function isUnit(family: UnitFamily, unit: string): boolean {
  return Object.prototype.hasOwnProperty.call(UNIT_FAMILIES[family], unit);
}

/** Converte para a base da família. Devolve também a referência de pressão. */
export function toBase(
  value: number,
  family: UnitFamily,
  unit: string,
): { value: number; ref: string } | null {
  if (!isUnit(family, unit) || !Number.isFinite(value)) return null;
  const def = UNIT_FAMILIES[family][unit]!;
  return { value: value * def.factor + (def.offset ?? 0), ref: def.ref ?? '' };
}

/** Lê número em formato brasileiro ("1.200,5") ou internacional ("1200.5"). */
export function parseNumber(raw: string): number | null {
  const s = raw.trim().replace(/\s/g, '');
  if (!/^-?\d[\d.,]*$/.test(s)) return null;
  let normalized: string;
  if (s.includes(',') && s.includes('.')) {
    normalized = s.lastIndexOf(',') > s.lastIndexOf('.')
      ? s.replace(/\./g, '').replace(',', '.')
      : s.replace(/,/g, '');
  } else if (s.includes(',')) {
    normalized = s.replace(',', '.');
  } else if (/^-?\d{1,3}(\.\d{3})+$/.test(s)) {
    normalized = s.replace(/\./g, '');
  } else {
    normalized = s;
  }
  const n = Number(normalized);
  return Number.isFinite(n) ? n : null;
}
