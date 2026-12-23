import type { UnitFamily } from './units.js';

export const DOMAINS = {
  espaco: 'Espaço físico',
  acesso: 'Acesso e rota de entrega',
  estrutura: 'Estrutura e carga',
  energia: 'Energia elétrica',
  hvac: 'Climatização e ventilação',
  agua: 'Abastecimento de água',
  drenagem: 'Drenagem e efluentes',
  vapor: 'Vapor',
  gases: 'Gases e ar comprimido',
  ti: 'Rede e conectividade',
} as const;
export type Domain = keyof typeof DOMAINS;

export const METHODS = {
  medicao: 'Medição em campo',
  laudo: 'Laudo ou parecer de profissional habilitado',
  projeto: 'Projeto ou documento de engenharia vigente',
  inspecao_visual: 'Inspeção visual presencial',
  declaracao: 'Informação declarada (sem comprovação)',
  foto: 'Fotografia',
} as const;
export type Method = keyof typeof METHODS;

export const FAMILIES = {
  autoclave: 'Autoclave / esterilizador',
  analisador: 'Analisador laboratorial',
} as const;
export type Family = keyof typeof FAMILIES;

export const OPERATORS = {
  gte: 'no mínimo',
  lte: 'no máximo',
  eq: 'igual a',
  range: 'entre',
  in: 'uma das opções',
  exige: 'deve existir',
  nao_aplicavel: 'não se aplica',
} as const;
export type Operator = keyof typeof OPERATORS;

export interface Attribute {
  key: string;
  domain: Domain;
  label: string;
  type: 'number' | 'boolean' | 'enum';
  unitFamily?: UnitFamily;
  defaultUnit?: string;
  options?: string[];
  defaultOperator: Operator;
  /** Métodos de verificação aceitos como evidência. Fotografia nunca é aceita. */
  methods: Method[];
  /** Adequação a ser avaliada pela equipe responsável quando houver problema. */
  action: string;
}

const ENGINEERING: Method[] = ['medicao', 'laudo', 'projeto'];
const DIMENSION: Method[] = ['medicao', 'projeto', 'laudo'];
const PRESENCE: Method[] = ['medicao', 'laudo', 'projeto', 'inspecao_visual'];

function num(
  key: string, label: string, unitFamily: UnitFamily, defaultUnit: string,
  defaultOperator: Operator, methods: Method[], action: string,
): Attribute {
  return { key, domain: key.split('.')[0] as Domain, label, type: 'number', unitFamily, defaultUnit, defaultOperator, methods, action };
}
function bool(key: string, label: string, action: string, methods: Method[] = PRESENCE): Attribute {
  return { key, domain: key.split('.')[0] as Domain, label, type: 'boolean', defaultOperator: 'exige', methods, action };
}

const A_ESPACO = 'Avaliar com arquitetura a disponibilidade de área, incluindo folgas de instalação e manutenção; considerar remanejamento de layout ou outro ambiente.';
const A_ROTA = 'Levantar a rota completa de entrega (portas, corredores, elevadores) e avaliar com o fornecedor desmontagem, içamento ou adequação de vãos.';
const A_ELETRICA = 'Solicitar à engenharia elétrica avaliação do circuito, proteção, capacidade do quadro e alimentador antes da aquisição.';
const A_HVAC = 'Solicitar avaliação de climatização e ventilação considerando a carga térmica informada pelo fabricante.';
const A_AGUA = 'Solicitar avaliação hidráulica (ponto, pressão, vazão e qualidade da água), com análise laboratorial quando aplicável.';
const A_DRENO = 'Avaliar com engenharia a rede de drenagem, material da tubulação, temperatura de descarte e destinação do efluente.';

export const ATTRIBUTES: Attribute[] = [
  num('espaco.largura_livre', 'Largura livre no local de instalação', 'length', 'mm', 'gte', DIMENSION, A_ESPACO),
  num('espaco.profundidade_livre', 'Profundidade livre no local de instalação', 'length', 'mm', 'gte', DIMENSION, A_ESPACO),
  num('espaco.altura_livre', 'Altura livre no local de instalação', 'length', 'mm', 'gte', DIMENSION, A_ESPACO),
  num('espaco.bancada_largura', 'Largura de bancada disponível', 'length', 'mm', 'gte', DIMENSION, A_ESPACO),
  num('espaco.bancada_profundidade', 'Profundidade de bancada disponível', 'length', 'mm', 'gte', DIMENSION, A_ESPACO),
  num('acesso.largura_rota', 'Menor largura na rota de entrega', 'length', 'mm', 'gte', DIMENSION, A_ROTA),
  num('acesso.altura_rota', 'Menor altura na rota de entrega', 'length', 'mm', 'gte', DIMENSION, A_ROTA),
  num('estrutura.capacidade_distribuida', 'Capacidade de carga distribuída do piso', 'surface_load', 'kgf/m²', 'gte', ['laudo', 'projeto'], 'Solicitar a engenheiro civil/estrutural a verificação da capacidade da laje ou piso para a carga do equipamento em operação.'),
  num('estrutura.capacidade_bancada', 'Capacidade de carga da bancada', 'mass', 'kg', 'gte', ['laudo', 'projeto', 'medicao'], 'Verificar capacidade e rigidez da bancada ou providenciar bancada dimensionada.'),
  num('energia.tensao', 'Tensão de alimentação', 'voltage', 'V', 'eq', ENGINEERING, A_ELETRICA),
  { key: 'energia.fases', domain: 'energia', label: 'Tipo de alimentação', type: 'enum', options: ['monofasico', 'bifasico', 'trifasico'], defaultOperator: 'in', methods: ENGINEERING, action: A_ELETRICA },
  num('energia.frequencia', 'Frequência', 'frequency', 'Hz', 'eq', ENGINEERING, A_ELETRICA),
  num('energia.corrente_disponivel', 'Corrente disponível no circuito dedicado', 'current', 'A', 'gte', ENGINEERING, A_ELETRICA),
  num('energia.potencia_ativa', 'Potência ativa disponível', 'active_power', 'kW', 'gte', ENGINEERING, A_ELETRICA),
  num('energia.potencia_aparente', 'Potência aparente disponível', 'apparent_power', 'kVA', 'gte', ENGINEERING, A_ELETRICA),
  bool('energia.aterramento', 'Aterramento verificado', A_ELETRICA, ENGINEERING),
  bool('energia.emergencia', 'Circuito de emergência ou nobreak', A_ELETRICA, ENGINEERING),
  num('hvac.temperatura', 'Temperatura ambiente', 'temperature', '°C', 'range', ['medicao', 'laudo', 'projeto'], A_HVAC),
  num('hvac.umidade', 'Umidade relativa', 'humidity', '%', 'range', ['medicao', 'laudo', 'projeto'], A_HVAC),
  num('hvac.capacidade_termica', 'Capacidade de remoção de calor disponível', 'thermal_power', 'BTU/h', 'gte', ENGINEERING, A_HVAC),
  bool('hvac.exaustao', 'Exaustão dedicada', A_HVAC),
  num('hvac.vazao_exaustao', 'Vazão de exaustão', 'air_flow', 'm³/h', 'gte', ENGINEERING, A_HVAC),
  bool('agua.ponto', 'Ponto de água no local', A_AGUA),
  num('agua.pressao', 'Pressão da água', 'pressure', 'kPa(g)', 'range', ENGINEERING, A_AGUA),
  num('agua.vazao', 'Vazão de água disponível', 'water_flow', 'L/min', 'gte', ENGINEERING, A_AGUA),
  num('agua.dureza', 'Dureza da água', 'hardness', 'mg/L CaCO3', 'lte', ['laudo', 'medicao'], A_AGUA),
  num('agua.condutividade', 'Condutividade da água', 'conductivity', 'µS/cm', 'lte', ['laudo', 'medicao'], A_AGUA),
  bool('drenagem.ponto', 'Ponto de drenagem no local', A_DRENO),
  num('drenagem.temperatura_suportada', 'Temperatura suportada pela drenagem', 'temperature', '°C', 'gte', ENGINEERING, A_DRENO),
  bool('vapor.disponivel', 'Rede de vapor disponível', 'Avaliar rede de vapor existente ou configuração do equipamento com gerador próprio, com o fabricante.', ENGINEERING),
  num('vapor.pressao', 'Pressão do vapor', 'pressure', 'kPa(g)', 'range', ENGINEERING, 'Avaliar pressão e qualidade do vapor da rede com engenharia.'),
  bool('gases.ar_comprimido', 'Ar comprimido no local', 'Avaliar disponibilidade e qualidade de ar comprimido com a engenharia de gases.', ENGINEERING),
  num('gases.pressao_ar', 'Pressão do ar comprimido', 'pressure', 'kPa(g)', 'range', ENGINEERING, 'Avaliar pressão e vazão do ar comprimido com a engenharia de gases.'),
  bool('ti.ponto_rede', 'Ponto de rede de dados', 'Solicitar à TI ponto de rede, endereçamento e avaliação de segurança da integração.'),
];

const BY_KEY = new Map(ATTRIBUTES.map((a) => [a.key, a]));
export function attribute(key: string): Attribute | undefined {
  return BY_KEY.get(key);
}

/**
 * Itens que precisam ser investigados por família. Não contêm valores: só garantem
 * que a ausência de um requisito apareça como "desconhecido" em vez de passar em branco.
 */
export const CHECKLISTS: Record<Family, string[]> = {
  autoclave: [
    'espaco.largura_livre', 'espaco.profundidade_livre', 'espaco.altura_livre',
    'acesso.largura_rota', 'acesso.altura_rota', 'estrutura.capacidade_distribuida',
    'energia.tensao', 'energia.fases', 'energia.frequencia', 'energia.corrente_disponivel',
    'hvac.capacidade_termica', 'hvac.exaustao', 'agua.ponto', 'agua.pressao',
    'drenagem.ponto', 'drenagem.temperatura_suportada', 'vapor.disponivel', 'gases.ar_comprimido',
  ],
  analisador: [
    'espaco.bancada_largura', 'espaco.bancada_profundidade', 'estrutura.capacidade_bancada',
    'acesso.largura_rota', 'energia.tensao', 'energia.frequencia', 'energia.potencia_aparente',
    'energia.aterramento', 'energia.emergencia', 'hvac.temperatura', 'hvac.umidade',
    'hvac.capacidade_termica', 'agua.ponto', 'agua.condutividade', 'drenagem.ponto', 'ti.ponto_rede',
  ],
};
