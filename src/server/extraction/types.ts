import type { Operator } from '../../shared/catalog.js';

export interface Candidate {
  attributeKey: string;
  operator: Operator;
  value: number | string[] | boolean | null;
  valueMax: number | null;
  unit: string | null;
  condition: string | null;
  variant: string | null;
  page: number;
  quote: string;
}

export interface Extraction {
  candidates: Candidate[];
  /** Avisos ao revisor (exigências fora do catálogo, limitações da leitura). */
  messages: string[];
}
