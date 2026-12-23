import { createContext, useContext, useEffect, useRef, useState, type ReactNode, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { ApiError } from './api';
import { FINDING_STATUS, type FindingStatus, type Permission, type Role } from '../shared/labels';

export interface Me {
  user: { id: string; name: string; email: string; role: Role; registration: string | null };
  org: { id: string; name: string; kind: string; ai_provider: string | null };
  permissions: Permission[];
  csrf: string;
  ai: { providers: { id: string; label: string; model: string; host: string }[] };
  ocr: { enabled: boolean };
}

export const SessionContext = createContext<{ me: Me; refresh: () => Promise<void> } | null>(null);
export function useSession() {
  const ctx = useContext(SessionContext)!;
  return { ...ctx, can: (p: Permission) => ctx.me.permissions.includes(p) };
}

export function Page({ title, crumbs, actions, children }: { title: string; crumbs?: ReactNode; actions?: ReactNode; children: ReactNode }) {
  useEffect(() => { document.title = `${title} · InfraCheck`; }, [title]);
  return (
    <>
      <div className="page-head">
        <div>
          {crumbs && <div className="crumbs">{crumbs}</div>}
          <h1>{title}</h1>
        </div>
        {actions && <div className="row">{actions}</div>}
      </div>
      {children}
    </>
  );
}

export function Loading({ error }: { error: string | null }) {
  return error ? <p className="error" role="alert">{error}</p> : <p className="muted">Carregando…</p>;
}

export function Empty({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      <h3>{title}</h3>
      {children && <p className="muted">{children}</p>}
      {action}
    </div>
  );
}

const ICONS: Record<FindingStatus, ReactNode> = {
  consistente: <path d="M2 8.5l4 4 8-9" />,
  divergente: <path d="M3 3l10 10M13 3L3 13" />,
  desconhecido: <path d="M5 5.5C5 2 11 2 11 5.5c0 2.5-3 2.5-3 5M8 13v1.5" />,
  conflitante: <path d="M2 5h11l-3-3M14 11H3l3 3" />,
  evidencia_vencida: <path d="M8 4v4l3 2M8 1.5a6.5 6.5 0 100 13 6.5 6.5 0 000-13z" />,
  nao_aplicavel: <path d="M3 8h10" />,
};

export function StatusTag({ status }: { status: FindingStatus }) {
  return (
    <span className={`tag s-${status}`}>
      <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">{ICONS[status]}</svg>
      {FINDING_STATUS[status]}
    </span>
  );
}

export function Tag({ children, tone = 'neutral' }: { children: ReactNode; tone?: FindingStatus | 'neutral' }) {
  return <span className={`tag s-${tone}`}>{children}</span>;
}

export function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog ref={ref} onCancel={(e) => { e.preventDefault(); onClose(); }} aria-label={title}>
      <header>
        <h2>{title}</h2>
        <button type="button" onClick={onClose}>Fechar</button>
      </header>
      <div className="body">{children}</div>
    </dialog>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="field">
      {label}
      {children}
      {hint && <span className="hint">{hint}</span>}
    </label>
  );
}

export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | Error | null>(null);
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      return true;
    } catch (e) {
      setError(e as Error);
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run };
}

export function ErrorNote({ error }: { error: ApiError | Error | null }) {
  if (!error) return null;
  const details = error instanceof ApiError ? error.details : undefined;
  return (
    <div className="note bad" role="alert">
      {error.message}
      {details && <ul>{details.map((d) => <li key={d}>{d}</li>)}</ul>}
    </div>
  );
}

export function Form({ onSubmit, submit, children, extra }: {
  onSubmit: (data: FormData) => Promise<unknown>; submit: string; children: ReactNode; extra?: ReactNode;
}) {
  const { busy, error, run } = useAction();
  const handle = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    void run(() => onSubmit(data));
  };
  return (
    <form className="stack" onSubmit={handle}>
      {children}
      <ErrorNote error={error} />
      <div className="row">
        <button className="primary" disabled={busy}>{busy ? 'Aguarde…' : submit}</button>
        {extra}
      </div>
    </form>
  );
}

export const str = (d: FormData, key: string) => String(d.get(key) ?? '').trim();
export const orNull = (d: FormData, key: string) => str(d, key) || null;

export function Back({ to, children }: { to: string; children: ReactNode }) {
  return <Link to={to}>{children}</Link>;
}
