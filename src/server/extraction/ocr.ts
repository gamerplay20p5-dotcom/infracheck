/** OCR local (Tesseract, português) ou um serviço de documentos hospedado na própria rede. */
import { createRequire } from 'node:module';
import path from 'node:path';
import { createCanvas } from '@napi-rs/canvas';
import { getDocument, VerbosityLevel } from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { OcrConfig } from '../config.js';

export const MAX_OCR_PAGES = 100;
const require = createRequire(import.meta.url);
const packageDir = (name: string) => path.dirname(require.resolve(`${name}/package.json`));

export async function ocrPages(config: OcrConfig, bytes: Buffer, mime: string): Promise<string[]> {
  if (config.engine === 'http') return remote(config.url!, bytes, mime);
  const { createWorker } = await import('tesseract.js');
  const worker = await createWorker('por', 1, {
    langPath: path.join(packageDir('@tesseract.js-data/por'), '4.0.0_best_int'),
    cacheMethod: 'none',
  });
  try {
    const read = async (image: Buffer) => (await worker.recognize(image)).data.text;
    if (mime.startsWith('image/')) return [await read(bytes)];
    const task = getDocument({
      data: new Uint8Array(bytes), verbosity: VerbosityLevel.ERRORS,
      wasmUrl: `${packageDir('pdfjs-dist')}/wasm/`, standardFontDataUrl: `${packageDir('pdfjs-dist')}/standard_fonts/`,
    });
    try {
      const pdf = await task.promise;
      if (pdf.numPages > MAX_OCR_PAGES) throw new Error(`PDF com mais de ${MAX_OCR_PAGES} páginas para OCR. Divida o documento.`);
      const pages: string[] = [];
      for (let n = 1; n <= pdf.numPages; n++) {
        const page = await pdf.getPage(n);
        const base = page.getViewport({ scale: 1 });
        // Cerca de 200 dpi, com teto para páginas grandes (plantas).
        const viewport = page.getViewport({ scale: Math.min(2.8, 3000 / Math.max(base.width, base.height)) });
        const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
        await page.render({ canvas: canvas as never, viewport }).promise;
        pages.push(await read(canvas.toBuffer('image/png')));
      }
      return pages;
    } finally {
      await task.destroy();
    }
  } finally {
    await worker.terminate();
  }
}

/** Contrato: POST do arquivo (corpo binário); resposta {"pages": ["texto da página 1", ...]}. */
async function remote(url: string, bytes: Buffer, mime: string): Promise<string[]> {
  const res = await fetch(url, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(280_000),
    headers: { 'content-type': mime }, body: new Uint8Array(bytes),
  });
  if (!res.ok) throw new Error(`O serviço de OCR respondeu com erro ${res.status}.`);
  const data = (await res.json()) as { pages?: unknown };
  if (!Array.isArray(data.pages) || !data.pages.every((p) => typeof p === 'string')) {
    throw new Error('O serviço de OCR não devolveu o formato esperado.');
  }
  return data.pages;
}
