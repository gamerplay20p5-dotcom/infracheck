/** Conferência determinística: o trecho citado existe na página e contém o valor e a unidade? */
import type { Attribute } from '../../shared/catalog.js';
import { parseNumber, UNIT_FAMILIES } from '../../shared/units.js';

export const VERIFICATION = {
  conferida: 'Trecho localizado na página e coerente com o valor',
  trecho_nao_encontrado: 'O trecho citado não foi localizado na página indicada',
  valor_nao_confere: 'O valor ou a unidade não aparecem no trecho citado',
  sem_texto: 'Página sem camada de texto: confira visualmente no original',
  manual_sem_trecho: 'Registro manual sem trecho: confira no original',
  lido_ocr: 'Trecho lido por OCR: confira no original, pois a leitura pode trocar números',
} as const;
export type Verification = keyof typeof VERIFICATION;

export function normalizeText(s: string): string {
  return s
    .normalize('NFKC')
    .replace(/\u00ad/g, '')
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/[“”]/g, '"')
    .replace(/-\s*\n\s*/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/** Todas as leituras possíveis dos números do texto ("1.200" pode ser mil e duzentos ou um vírgula dois). */
function numbersIn(text: string): number[] {
  return (text.match(/\d+(?:[.,]\d+)*/g) ?? []).flatMap((token) => {
    const values = [parseNumber(token), Number(token.replace(/,/g, '.'))];
    return values.filter((v): v is number => v !== null && Number.isFinite(v));
  });
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function unitIn(quote: string, attr: Attribute, unit: string): boolean {
  if (!attr.unitFamily) return true;
  const def = UNIT_FAMILIES[attr.unitFamily][unit];
  if (!def) return false;
  // Para pressão, o texto costuma omitir a referência "(g)".
  const bare = unit.replace(/\((g|abs)\)$/, '');
  const names = [unit, bare, ...(def.aliases ?? [])].map((u) => normalizeText(u));
  return names.some((n) => new RegExp(`(^|[^a-zà-ú])${escape(n)}($|[^a-zà-ú])`).test(quote));
}

export interface Claim {
  quote: string | null;
  page: number | null;
  value: number | null;
  valueMax: number | null;
  unit: string | null;
}

export function verifyClaim(claim: Claim, pages: string[], attr: Attribute, ocr: ReadonlySet<number> = new Set()): Verification {
  if (claim.page === null) return 'manual_sem_trecho';
  const pageText = normalizeText(pages[claim.page - 1] ?? '');
  if (pageText.replace(/\s/g, '').length < 20 && pages.length >= claim.page) return 'sem_texto';
  if (!pages.length) return 'sem_texto';
  if (!claim.quote?.trim()) return 'manual_sem_trecho';
  const quote = normalizeText(claim.quote);
  if (quote.length < 6 || !pageText.includes(quote)) return 'trecho_nao_encontrado';
  if (attr.type === 'number') {
    const found = numbersIn(quote);
    const present = (v: number | null) => v === null || found.some((f) => Math.abs(f - Math.abs(v)) < 1e-9);
    if (claim.value === null || !present(claim.value) || !present(claim.valueMax)) return 'valor_nao_confere';
    if (claim.unit && !unitIn(quote, attr, claim.unit)) return 'valor_nao_confere';
  }
  // O OCR pode ler 330 onde está 380, e o trecho bateria com o próprio erro.
  return ocr.has(claim.page) ? 'lido_ocr' : 'conferida';
}
