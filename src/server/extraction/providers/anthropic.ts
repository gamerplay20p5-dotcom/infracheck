import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import type { Extraction } from '../types.js';
import { documentText, Output, parseOutput, stopped, SYSTEM, task, type AiInput } from './common.js';

const MAX_PDF_BYTES = 22 * 1024 * 1024;

export async function extractWithClaude(input: AiInput, modelId: string, client = new Anthropic()): Promise<Extraction> {
  if (input.mime === 'application/pdf' && input.bytes.length > MAX_PDF_BYTES) {
    throw new Error('PDF grande demais para a extração por IA (limite de 22 MB). Divida o arquivo.');
  }
  const document: Anthropic.Beta.BetaContentBlockParam = input.mime === 'application/pdf'
    ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: input.bytes.toString('base64') } }
    : { type: 'document', source: { type: 'text', media_type: 'text/plain', data: documentText(input) } };

  const stream = client.beta.messages.stream({
    model: modelId,
    max_tokens: 64000,
    thinking: { type: 'adaptive' },
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    system: SYSTEM,
    // Só o esquema, sem auto-parse do SDK: o motivo de parada precisa ser checado antes de ler o JSON.
    output_config: { effort: 'high', format: { type: 'json_schema', schema: betaZodOutputFormat(Output).schema } },
    messages: [{ role: 'user', content: [document, { type: 'text', text: task(input) }] }],
  });
  const message = await stream.finalMessage();

  if (message.stop_reason !== 'end_turn') {
    throw stopped(message.stop_reason === 'refusal' ? 'o modelo recusou a solicitação'
      : message.stop_reason === 'max_tokens' ? 'resposta truncada (documento extenso demais)'
        : `resposta inválida (${message.stop_reason})`);
  }
  // Se houve troca de modelo (fallback), vale apenas o texto posterior à troca.
  const switched = message.content.map((b) => b.type).lastIndexOf('fallback');
  return parseOutput(message.content.slice(switched + 1).map((b) => (b.type === 'text' ? b.text : '')).join(''));
}
