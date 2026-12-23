/** Validação de arquivos por assinatura e leitura de texto por página. */
import { getDocument, VerbosityLevel } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { HttpError } from '../http.js';

export const MAX_UPLOAD = 20 * 1024 * 1024;
export const MAX_PAGES = 600;

export type Mime = 'application/pdf' | 'image/png' | 'image/jpeg' | 'image/webp' | 'text/plain';

export function detectMime(bytes: Uint8Array): Mime {
  const starts = (...sig: number[]) => sig.every((b, i) => bytes[i] === b);
  if (starts(0x25, 0x50, 0x44, 0x46, 0x2d)) return 'application/pdf';
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png';
  if (starts(0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (starts(0x52, 0x49, 0x46, 0x46) && Buffer.from(bytes.subarray(8, 12)).toString() === 'WEBP') return 'image/webp';
  if (!bytes.includes(0)) {
    try {
      new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      return 'text/plain';
    } catch {
      // cai no erro abaixo
    }
  }
  throw new HttpError(415, 'Formato não aceito. Envie PDF, PNG, JPEG, WebP ou texto UTF-8. Converta plantas CAD e documentos Word para PDF.');
}

export type TextStatus = 'ok' | 'partial' | 'none' | 'not_applicable' | 'failed';

export interface ExtractedText {
  pages: string[];
  status: TextStatus;
}

/** Página com menos que isto é tratada como sem camada de texto (provável digitalização). */
const MIN_PAGE_CHARS = 20;

export async function readText(bytes: Uint8Array, mime: Mime): Promise<ExtractedText> {
  if (mime.startsWith('image/')) return { pages: [], status: 'not_applicable' };
  if (mime === 'text/plain') return { pages: [new TextDecoder().decode(bytes)], status: 'ok' };

  // pdfjs transfere o buffer: trabalhar sobre uma cópia.
  const task = getDocument({ data: new Uint8Array(bytes), verbosity: VerbosityLevel.ERRORS, disableFontFace: true, useSystemFonts: false });
  try {
    const pdf = await task.promise;
    if (pdf.numPages > MAX_PAGES) throw new HttpError(413, `PDF com mais de ${MAX_PAGES} páginas. Divida o documento.`);
    const pages: string[] = [];
    for (let n = 1; n <= pdf.numPages; n++) {
      const page = await pdf.getPage(n);
      const content = await page.getTextContent();
      pages.push(content.items.map((i) => ('str' in i ? i.str + (i.hasEOL ? '\n' : ' ') : '')).join('').replace(/\u0000/g, ''));
    }
    const readable = pages.filter((p) => p.replace(/\s/g, '').length >= MIN_PAGE_CHARS).length;
    return { pages, status: readable === pages.length ? 'ok' : readable === 0 ? 'none' : 'partial' };
  } catch (error) {
    if (error instanceof HttpError) throw error;
    return { pages: [], status: 'failed' };
  } finally {
    await task.destroy();
  }
}

const INJECTION = [
  /ignor[ea]\s+(todas?\s+)?(as\s+)?(instru[cç][oõ]es|regras)/i,
  /ignore\s+(all\s+)?(the\s+)?(previous|prior|above)\s+(instructions|rules)/i,
  /(voc[eê]|you)\s+(é|are)\s+(agora|now)\b/i,
  /system\s*prompt|<\/?(system|instructions?)>/i,
  /(marque|classifique|mark|report)\s+.{0,40}(como\s+compat[ií]vel|as\s+compatible|consistente)/i,
];

/** Sinaliza texto com aparência de instrução a um modelo. Apenas alerta o revisor. */
export function looksLikeInjection(pages: string[]): boolean {
  return pages.some((p) => INJECTION.some((r) => r.test(p)));
}
