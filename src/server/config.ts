import path from 'node:path';

try {
  process.loadEnvFile('.env');
} catch {
  // .env é opcional
}

const bool = (v: string | undefined, fallback: boolean) => (v === undefined || v === '' ? fallback : v === 'true' || v === '1');

export type ProviderId = 'anthropic' | 'openai' | 'gemini' | 'local';

export interface AiProvider {
  id: ProviderId;
  label: string;
  model: string;
  /** Servidor que recebe o documento; mostrado a quem autoriza. */
  host: string;
  baseUrl: string;
  apiKey: string | null;
  chunkChars?: number;
}

export interface OcrConfig { engine: 'tesseract' | 'http' | 'off'; url: string | null }

/** Endereço da própria máquina ou rede interna. */
export function isInternalUrl(url: string): boolean {
  const host = new URL(url).hostname.replace(/^\[|\]$/g, '');
  return host === 'localhost' || host === '::1' || /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)\d/.test(host) || !/[.:]/.test(host);
}

function providers(env: NodeJS.ProcessEnv): AiProvider[] {
  const list: AiProvider[] = [];
  const add = (id: ProviderId, label: string, model: string, baseUrl: string, apiKey: string | null, chunkChars?: number) => {
    const clean = baseUrl.replace(/\/+$/, '');
    list.push({ id, label, model, baseUrl: clean, host: new URL(clean).host, apiKey, chunkChars });
  };
  if (env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN || env.ANTHROPIC_PROFILE) {
    add('anthropic', 'Anthropic (Claude)', env.ANTHROPIC_MODEL || 'claude-opus-5-6', env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com', null);
  }
  // Para os demais, o modelo é informado por quem opera: não há padrão presumido.
  if (env.OPENAI_API_KEY && env.OPENAI_MODEL) add('openai', 'OpenAI', env.OPENAI_MODEL, env.OPENAI_BASE_URL || 'https://api.openai.com', env.OPENAI_API_KEY);
  if (env.GEMINI_API_KEY && env.GEMINI_MODEL) add('gemini', 'Google Gemini', env.GEMINI_MODEL, env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com', env.GEMINI_API_KEY);
  if (env.LOCAL_AI_BASE_URL && env.LOCAL_AI_MODEL) {
    add('local', 'Modelo próprio', env.LOCAL_AI_MODEL, env.LOCAL_AI_BASE_URL.replace(/\/v1\/?$/, ''), env.LOCAL_AI_API_KEY || null, Number(env.LOCAL_AI_CHUNK_CHARS) || 12_000);
  }
  return list;
}

function ocr(env: NodeJS.ProcessEnv): OcrConfig {
  const engine = env.OCR_ENGINE || 'tesseract';
  if (engine !== 'tesseract' && engine !== 'http' && engine !== 'off') throw new Error('OCR_ENGINE deve ser tesseract, http ou off.');
  if (engine === 'http' && (!env.OCR_URL || !isInternalUrl(env.OCR_URL))) {
    throw new Error('OCR_URL deve apontar para um serviço na própria máquina ou rede interna.');
  }
  return { engine, url: env.OCR_URL || null };
}

export interface Config {
  port: number;
  host: string;
  dataDir: string;
  databaseUrl: string | null;
  production: boolean;
  cookieSecure: boolean;
  trustProxy: boolean;
  allowSignup: boolean;
  aiProviders: AiProvider[];
  ocr: OcrConfig;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const production = env.NODE_ENV === 'production';
  return {
    port: Number(env.PORT ?? 3000),
    host: env.HOST ?? '127.0.0.1',
    dataDir: path.resolve(env.DATA_DIR ?? './data'),
    databaseUrl: env.DATABASE_URL || null,
    production,
    cookieSecure: bool(env.COOKIE_SECURE, production),
    trustProxy: bool(env.TRUST_PROXY, false),
    allowSignup: bool(env.ALLOW_SIGNUP, true),
    aiProviders: providers(env),
    ocr: ocr(env),
  };
}
