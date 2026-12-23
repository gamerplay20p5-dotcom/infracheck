/**
 * Modelo próprio, por API compatível com OpenAI (Ollama, vLLM, LM Studio, llama.cpp).
 * Recebe só texto, em blocos de páginas: servidores locais podem truncar entradas longas sem avisar.
 */
import type { Extraction } from '../types.js';
import { documentText, jsonSchema, markedPages, parseOutput, postJson, stopped, SYSTEM, task, type AiInput } from './common.js';

export function chunks(pages: string[], limit: number): { offset: number; pages: string[] }[] {
  const out: { offset: number; pages: string[] }[] = [];
  let size = 0;
  pages.forEach((page, i) => {
    if (page.length > limit) throw stopped(`a página ${i + 1} excede o limite de texto do modelo local (LOCAL_AI_CHUNK_CHARS)`);
    if (!out.length || size + page.length > limit) {
      out.push({ offset: i, pages: [] });
      size = 0;
    }
    out.at(-1)!.pages.push(page);
    size += page.length;
  });
  return out;
}

export async function extractWithLocal(input: AiInput, model: string, baseUrl: string, key: string | null, chunkChars: number): Promise<Extraction> {
  documentText(input);
  const result: Extraction = { candidates: [], messages: [] };
  const schema = jsonSchema();
  for (const chunk of chunks(input.pages, chunkChars)) {
    const res = await postJson(`${baseUrl}/v1/chat/completions`, key ? { authorization: `Bearer ${key}` } : {}, {
      model,
      temperature: 0,
      response_format: { type: 'json_schema', json_schema: { name: 'requisitos', strict: true, schema } },
      messages: [
        // O esquema também vai no texto, para servidores que ignoram response_format.
        { role: 'system', content: `${SYSTEM}\n\nAnswer only with JSON matching this schema:\n${JSON.stringify(schema)}` },
        { role: 'user', content: `<document>\n${markedPages(chunk.pages, chunk.offset)}\n</document>\n\n${task(input)}` },
      ],
    });
    const choice = res.choices?.[0];
    if (choice?.finish_reason !== 'stop') throw stopped(`resposta incompleta (${choice?.finish_reason ?? 'sem resposta'})`);
    const part = parseOutput(String(choice.message?.content ?? ''));
    result.candidates.push(...part.candidates);
    result.messages.push(...part.messages);
  }
  return result;
}
