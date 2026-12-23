import type { AiProvider } from '../../config.js';
import type { Extraction } from '../types.js';
import { extractWithClaude } from './anthropic.js';
import type { AiInput } from './common.js';
import { extractWithGemini } from './gemini.js';
import { extractWithLocal } from './local.js';
import { extractWithOpenAI } from './openai.js';

/** Usa exatamente o provedor autorizado. Nunca há troca automática para outra empresa. */
export function extractWithProvider(p: AiProvider, input: AiInput): Promise<Extraction> {
  switch (p.id) {
    case 'anthropic': return extractWithClaude(input, p.model);
    case 'openai': return extractWithOpenAI(input, p.model, p.baseUrl, p.apiKey!);
    case 'gemini': return extractWithGemini(input, p.model, p.baseUrl, p.apiKey!);
    case 'local': return extractWithLocal(input, p.model, p.baseUrl, p.apiKey, p.chunkChars!);
  }
}
