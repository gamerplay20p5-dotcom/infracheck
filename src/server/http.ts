import type { Context } from 'hono';
import { z } from 'zod';
import type { Config } from './config.js';
import type { Db, Tx } from './db/index.js';
import type { FileStorage } from './storage.js';
import { NEEDS_REGISTRATION, PERMISSIONS, type Permission, type Role } from '../shared/labels.js';

export interface Session {
  userId: string;
  orgId: string;
  role: Role;
  name: string;
  email: string;
  registration: string | null;
  csrf: string;
  tokenHash: string;
}

export type Env = { Variables: { session: Session } };
export type Ctx = Context<Env>;

export interface Deps {
  db: Db;
  storage: FileStorage;
  config: Config;
}

export class HttpError extends Error {
  constructor(readonly status: 400 | 401 | 403 | 404 | 409 | 413 | 415 | 429, message: string, readonly details?: unknown) {
    super(message);
  }
}

export function notFound(): never {
  throw new HttpError(404, 'Registro não encontrado.');
}

export async function body<S extends z.ZodType>(c: Ctx, schema: S): Promise<z.output<S>> {
  if (!c.req.header('content-type')?.startsWith('application/json')) {
    throw new HttpError(415, 'Envie os dados como application/json.');
  }
  const raw = await c.req.json().catch(() => {
    throw new HttpError(400, 'JSON inválido.');
  });
  return parse(schema, raw);
}

export function parse<S extends z.ZodType>(schema: S, value: unknown): z.output<S> {
  const result = schema.safeParse(value);
  if (!result.success) {
    const issue = result.error.issues[0];
    const where = issue?.path.join('.') || 'dados';
    throw new HttpError(400, `Campo inválido (${where}): ${issue?.message}`);
  }
  return result.data;
}

export function idParam(c: Ctx, name = 'id'): string {
  const value = c.req.param(name) ?? '';
  if (!z.guid().safeParse(value).success) notFound();
  return value;
}

export const text = (max = 200) => z.string().trim().min(1, 'obrigatório').max(max);
export const optionalText = (max = 2000) => z.string().trim().max(max).nullish().transform((v) => v || null);
export const optionalId = z.guid().nullish().transform((v) => v ?? null);
export const isoDate = z.iso.date();
export const optionalDate = z.union([isoDate, z.literal('')]).nullish().transform((v) => v || null);

export function can(session: Session, permission: Permission): boolean {
  return (PERMISSIONS[permission] as Role[]).includes(session.role)
    && (!NEEDS_REGISTRATION.includes(permission) || Boolean(session.registration));
}

export function authorize(c: Ctx, permission: Permission): Session {
  const session = c.get('session');
  if (!(PERMISSIONS[permission] as Role[]).includes(session.role)) {
    throw new HttpError(403, 'Seu perfil não permite esta ação.');
  }
  if (NEEDS_REGISTRATION.includes(permission) && !session.registration) {
    throw new HttpError(403, 'Esta ação exige registro profissional no seu perfil (Configurações).');
  }
  return session;
}

/** Executa sob a instituição da sessão atual. */
export function scoped<T>(deps: Deps, c: Ctx, fn: (tx: Tx, session: Session) => Promise<T>): Promise<T> {
  const session = c.get('session');
  return deps.db.org(session.orgId, (tx) => fn(tx, session));
}

export async function audit(
  tx: Tx, session: Pick<Session, 'orgId' | 'userId'>, action: string, entity: string,
  entityId: string | null, details: Record<string, unknown> = {},
) {
  await tx.query(
    'INSERT INTO audit_events (org_id, user_id, action, entity, entity_id, details) VALUES ($1,$2,$3,$4,$5,$6)',
    [session.orgId, session.userId, action, entity, entityId, JSON.stringify(details)],
  );
}
