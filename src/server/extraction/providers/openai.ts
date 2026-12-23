/** OpenAI, Responses API. */
import type { Extraction } from '../types.js';
import { documentText, jsonSchema, parseOutput, postJson, stopped, SYSTEM, task, type AiInput } from './common.js';

export async function extractWithOpenAI(input: AiInput, model: string, baseUrl: string, key: string): Promise<Extraction> {
  const document = input.mime === 'application/pdf'
    ? { type: 'input_file', filename: 'documento.pdf', file_data: `data:application/pdf;base64,${input.bytes.toString('base64')}` }
    : { type: 'input_text', text: documentText(input) };
  const res = await postJson(`${baseUrl}/v1/responses`, { authorization: `Bearer ${key}` }, {
    model,
    store: false,
    instructions: SYSTEM,
    input: [{ role: 'user', content: [document, { type: 'input_text', text: task(input) }] }],
    text: { format: { type: 'json_schema', name: 'requisitos', strict: true, schema: jsonSchema() } },
  });
  if (res.status !== 'completed') throw stopped(`resposta incompleta (${res.incomplete_details?.reason ?? res.status})`);
  const parts: any[] = (res.output ?? []).filter((o: any) => o.type === 'message').flatMap((o: any) => o.content ?? []);
  if (parts.some((p) => p.type === 'refusal')) throw stopped('o modelo recusou a solicitação');
  return parseOutput(parts.filter((p) => p.type === 'output_text').map((p) => p.text).join(''));
}
