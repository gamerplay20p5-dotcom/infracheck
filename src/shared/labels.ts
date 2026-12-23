export const ROLES = {
  admin: 'Administrador',
  gestor: 'Gestor',
  engenharia: 'Engenharia clínica / infraestrutura',
  vistoriador: 'Vistoriador',
  compras: 'Compras',
  leitor: 'Somente leitura',
} as const;
export type Role = keyof typeof ROLES;

export const PERMISSIONS = {
  'org.manage': ['admin'],
  'infra.write': ['admin', 'gestor', 'engenharia', 'vistoriador'],
  'observation.verify': ['admin', 'engenharia'],
  'equipment.write': ['admin', 'gestor', 'engenharia', 'compras'],
  'document.upload': ['admin', 'gestor', 'engenharia', 'vistoriador', 'compras'],
  'requirement.write': ['admin', 'gestor', 'engenharia', 'compras'],
  'requirement.review': ['admin', 'engenharia'],
  'request.write': ['admin', 'gestor', 'engenharia', 'compras'],
  'request.advance': ['admin', 'gestor', 'compras'],
  'request.exception': ['admin', 'engenharia'],
  'evaluation.run': ['admin', 'gestor', 'engenharia', 'vistoriador', 'compras'],
  'opinion.write': ['admin', 'engenharia'],
  'pending.write': ['admin', 'gestor', 'engenharia', 'vistoriador', 'compras'],
  'audit.read': ['admin', 'gestor'],
} satisfies Record<string, Role[]>;
export type Permission = keyof typeof PERMISSIONS;

/** Ações que exigem registro profissional preenchido no perfil. */
export const NEEDS_REGISTRATION: Permission[] = ['observation.verify', 'requirement.review', 'opinion.write'];

export const STAGES = {
  necessidade: 'Necessidade',
  analise: 'Análise de infraestrutura',
  adequacoes: 'Adequações',
  ordem_fornecimento: 'Ordem de fornecimento',
  recebimento: 'Recebimento',
  instalacao: 'Instalação',
  concluido: 'Concluído',
  cancelado: 'Cancelado',
} as const;
export type Stage = keyof typeof STAGES;
export const STAGE_FLOW: Stage[] = ['necessidade', 'analise', 'adequacoes', 'ordem_fornecimento', 'recebimento', 'instalacao', 'concluido'];
/** Etapas que comprometem recurso ou concluem o processo: passam pelo bloqueio. */
export const GATED_STAGES: Stage[] = ['ordem_fornecimento', 'recebimento', 'instalacao', 'concluido'];

export const FINDING_STATUS = {
  divergente: 'Divergência',
  conflitante: 'Informação conflitante',
  desconhecido: 'Desconhecido',
  evidencia_vencida: 'Evidência vencida',
  consistente: 'Consistente nas evidências revisadas',
  nao_aplicavel: 'Não aplicável',
} as const;
export type FindingStatus = keyof typeof FINDING_STATUS;

export const CRITICALITY = {
  critica: 'Crítica',
  alta: 'Alta',
  media: 'Média',
  a_definir: 'A definir',
} as const;
export type Criticality = keyof typeof CRITICALITY;

export const DOCUMENT_KINDS = {
  manual: 'Manual técnico / pré-instalação',
  proposta: 'Proposta comercial',
  edital: 'Edital / termo de referência',
  planta: 'Planta arquitetônica',
  engenharia: 'Documento de engenharia',
  laudo: 'Laudo / parecer',
  foto: 'Fotografia',
  outro: 'Outro',
} as const;
export type DocumentKind = keyof typeof DOCUMENT_KINDS;

export const LOCATION_KINDS = {
  facility: 'Unidade hospitalar',
  building: 'Prédio',
  floor: 'Andar',
  department: 'Setor',
  room: 'Sala',
} as const;
export type LocationKind = keyof typeof LOCATION_KINDS;

export const PENDING_KINDS = {
  obra: 'Adequação física',
  documento: 'Documento a obter',
  visita: 'Vistoria',
  confirmacao: 'Confirmação técnica',
} as const;
export type PendingKind = keyof typeof PENDING_KINDS;

export const PENDING_STATUS = {
  aberta: 'Aberta',
  em_andamento: 'Em andamento',
  resolvida: 'Resolvida',
  dispensada: 'Dispensada',
} as const;

export const OPINIONS = {
  sem_ressalvas: 'Favorável, sem ressalvas',
  com_ressalvas: 'Favorável, com ressalvas',
  requer_complemento: 'Requer complemento',
  desfavoravel: 'Desfavorável',
} as const;
export type Opinion = keyof typeof OPINIONS;

export const DISCLAIMER =
  'Análise preliminar de apoio à decisão administrativa e técnica. Não é laudo, certificação, ' +
  'autorização de funcionamento nem decisão de compra. Requisitos críticos e adequações devem ser ' +
  'validados por profissionais habilitados, pelo fabricante e pelas autoridades competentes.';
