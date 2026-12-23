import { useCallback, useEffect, useRef, useState } from 'react';

let csrf = '';
export const setCsrf = (value: string) => { csrf = value; };

export class ApiError extends Error {
  constructor(readonly status: number, message: string, readonly details?: string[]) {
    super(message);
  }
}

export async function api<T = unknown>(method: string, url: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = {};
  if (csrf) headers['x-csrf-token'] = csrf;
  let payload: BodyInit | undefined;
  if (body instanceof FormData) payload = body;
  else if (method !== 'GET') {
    headers['content-type'] = 'application/json';
    payload = JSON.stringify(body ?? {});
  }
  const response = await fetch(`/api${url}`, { method, headers, body: payload, credentials: 'same-origin' }).catch(() => {
    throw new ApiError(0, 'Sem conexão com o servidor. Verifique a rede e tente novamente.');
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (response.status === 401 && csrf) window.dispatchEvent(new Event('infracheck:expired'));
    throw new ApiError(response.status, (data as { error?: string }).error ?? 'A operação falhou.', (data as { details?: string[] }).details);
  }
  return data as T;
}

export function useLoad<T>(url: string | null) {
  const [state, setState] = useState<{ url: string | null; data: T | null; error: string | null }>({ url: null, data: null, error: null });
  const latest = useRef(0);
  const reload = useCallback(async () => {
    if (!url) return;
    const call = ++latest.current;
    try {
      const data = await api<T>('GET', url);
      if (call === latest.current) setState({ url, data, error: null });
    } catch (e) {
      if (call === latest.current) setState((s) => ({ url, data: s.url === url ? s.data : null, error: (e as Error).message }));
    }
  }, [url]);
  useEffect(() => { void reload(); }, [reload]);
  const current = state.url === url;
  return { data: current ? state.data : null, error: current ? state.error : null, reload };
}
