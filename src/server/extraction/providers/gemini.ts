/** Google Gemini, generateContent. */
import type { Extraction } from '../types.js';
import { documentText, jsonSchema, parseOutput, postJson, stopped, SYSTEM, task, type AiInput } from './common.js';

export async function extractWithGemini(input: AiInput, model: string, baseUrl: string, key: string): Promise<Extraction> {
  const document = input.mime === 'application/pdf'
    ? { inline_data: { mime_type: 'application/pdf', data: input.bytes.toString('base64') } }
    : { text: documentText(input) };
  const res = await postJson(`${baseUrl}/v1beta/models/${encodeURIComponent(model)}:generateContent`, { 'x-goog-api-key': key }, {
    systemInstruction: { parts: [{ text: SYSTEM }] },
    contents: [{ role: 'user', parts: [document, { text: task(input) }] }],
    generationConfig: { responseFormat: { text: { mimeType: 'APPLICATION_JSON', schema: jsonSchema() } } },
  });
  if (res.promptFeedback?.blockReason) throw stopped('o provedor bloqueou a solicitação');
  const candidate = res.candidates?.[0];
  if (candidate?.finishReason !== 'STOP') throw stopped(`resposta incompleta (${candidate?.finishReason ?? 'sem resposta'})`);
  return parseOutput((candidate.content?.parts ?? []).filter((p: any) => !p.thought).map((p: any) => p.text ?? '').join(''));
}
