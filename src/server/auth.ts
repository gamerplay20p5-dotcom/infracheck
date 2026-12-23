import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { Hono } from 'hono';
import { getConnInfo } from '@hono/node-server/conninfo';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { createMiddleware } from 'hono/factory';
import { z } from 'zod';
import { audit, body, HttpError, text, type Ctx, type Deps, type Env, type Session } from './http.js';
import type { Tx } from './db/index.js';
import { PERMISSIONS, type Permission } from '../shared/labels.js';

const COOKIE = 'ic_session';
const SESSION_HOURS = 12;
const N = 32768;

export const sha256 = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');
export const newToken = () => randomBytes(32).toString('base64url');

function derive(password: string, salt: Buffer, n: number): Promise<Buffer> {
  return new Promise((resolve, reject) =>
    scrypt(password, salt, 64, { N: n, r: 8, p: 1, maxmem: 128 * 1024 * 1024 }, (e, key) => (e ? reject(e) : resolve(key))));
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  return `scrypt$${N}$${salt.toString('base64')}$${(await derive(password, salt, N)).toString('base64')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [, n, salt, hash] = stored.split('$');
  if (!n || !salt || !hash) return false;
  const expected = Buffer.from(hash, 'base64');
  const actual = await derive(password, Buffer.from(salt, 'base64'), Number(n));
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

// Usado quando o e-mail não existe, para o tempo de resposta não revelar contas.
const dummyHash = hashPassword(newToken());

const password = z.string().min(10, 'use ao menos 10 caracteres').max(200);
const email = z.email('e-mail inválido').max(200).transform((v) => v.toLowerCase());

/** Limitador em memória (por instância). Em múltiplas instâncias, mover para o proxy ou Redis. */
function limiter(max: number, windowMs: number) {
  const hits = new Map<string, { count: number; reset: number }>();
  return (key: string) => {
    const now = Date.now();
    if (hits.size > 10_000) for (const [k, v] of hits) if (v.reset < now) hits.delete(k);
    const entry = hits.get(key);
    if (!entry || entry.reset < now) {
      hits.set(key, { count: 1, reset: now + windowMs });
      return;
    }
    if (++entry.count > max) throw new HttpError(429, 'Muitas tentativas. Aguarde alguns minutos.');
  };
}

function clientIp(c: Ctx, trustProxy: boolean): string {
  if (trustProxy) {
    const forwarded = c.req.header('x-forwarded-for')?.split(',').pop()?.trim();
    if (forwarded) return forwarded;
  }
  try {
    return getConnInfo(c).remote.address ?? 'local';
  } catch {
    return 'local';
  }
}

async function startSession(deps: Deps, c: Ctx, tx: Tx, userId: string) {
  const token = newToken();
  await tx.query('DELETE FROM sessions WHERE expires_at < now()');
  await tx.query(
    `INSERT INTO sessions (token_hash, user_id, csrf_token, expires_at) VALUES ($1,$2,$3, now() + interval '${SESSION_HOURS} hours')`,
    [sha256(token), userId, newToken()],
  );
  setCookie(c, COOKIE, token, {
    httpOnly: true, secure: deps.config.cookieSecure, sameSite: 'Lax', path: '/', maxAge: SESSION_HOURS * 3600,
  });
}

async function findSession(deps: Deps, c: Ctx): Promise<Session | null> {
  const token = getCookie(c, COOKIE);
  if (!token) return null;
  const tokenHash = sha256(token);
  const row = await deps.db.owner((tx) => tx.one<Session>(
    `SELECT u.id AS "userId", u.org_id AS "orgId", u.role, u.name, u.email,
            u.professional_registration AS registration, s.csrf_token AS csrf
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = $1 AND s.expires_at > now() AND u.active`,
    [tokenHash],
  ));
  return row ? { ...row, tokenHash } : null;
}

/** Exige sessão válida e, em escrita, o token anti-CSRF. */
export function requireSession(deps: Deps) {
  return createMiddleware<Env>(async (c, next) => {
    const session = await findSession(deps, c);
    if (!session) throw new HttpError(401, 'Sua sessão expirou. Entre novamente.');
    if (!['GET', 'HEAD'].includes(c.req.method) && c.req.header('x-csrf-token') !== session.csrf) {
      throw new HttpError(403, 'Token de segurança ausente ou inválido. Recarregue a página.');
    }
    c.set('session', session);
    await next();
  });
}

export function authRoutes(deps: Deps) {
  const app = new Hono<Env>();
  const loginLimit = limiter(10, 15 * 60_000);
  const signupLimit = limiter(20, 60 * 60_000);

  app.get('/config', (c) => c.json({ allowSignup: deps.config.allowSignup }));

  app.post('/signup', async (c) => {
    if (!deps.config.allowSignup) throw new HttpError(403, 'O cadastro de novas instituições está desativado.');
    signupLimit(clientIp(c, deps.config.trustProxy));
    const data = await body(c, z.object({
      orgName: text(), orgKind: text(40), name: text(), email, password,
    }));
    const hash = await hashPassword(data.password);
    await deps.db.owner(async (tx) => {
      if (await tx.one('SELECT 1 FROM users WHERE email = $1', [data.email])) {
        throw new HttpError(409, 'Não foi possível concluir o cadastro com este e-mail.');
      }
      const org = await tx.one<{ id: string }>('INSERT INTO organizations (name, kind) VALUES ($1,$2) RETURNING id', [data.orgName, data.orgKind]);
      const user = await tx.one<{ id: string }>(
        `INSERT INTO users (org_id, email, name, role, password_hash) VALUES ($1,$2,$3,'admin',$4) RETURNING id`,
        [org!.id, data.email, data.name, hash],
      );
      await audit(tx, { orgId: org!.id, userId: user!.id }, 'criou', 'instituição', org!.id);
      await startSession(deps, c, tx, user!.id);
    });
    return c.json({ ok: true }, 201);
  });

  app.post('/login', async (c) => {
    const data = await body(c, z.object({ email, password: z.string().max(200) }));
    loginLimit(`${clientIp(c, deps.config.trustProxy)}|${data.email}`);
    const user = await deps.db.owner((tx) => tx.one<{ id: string; org_id: string; password_hash: string; active: boolean }>(
      'SELECT id, org_id, password_hash, active FROM users WHERE email = $1', [data.email]));
    const valid = await verifyPassword(data.password, user?.password_hash ?? (await dummyHash));
    if (!user || !valid || !user.active) throw new HttpError(401, 'E-mail ou senha incorretos.');
    await deps.db.owner(async (tx) => {
      await startSession(deps, c, tx, user.id);
      await audit(tx, { orgId: user.org_id, userId: user.id }, 'entrou', 'sessão', null);
    });
    return c.json({ ok: true });
  });

  const invite = (tx: Tx, token: string) => tx.one<{ id: string; org_id: string; email: string; role: string; purpose: 'invite' | 'reset'; org_name: string }>(
    `SELECT i.id, i.org_id, i.email, i.role, i.purpose, o.name AS org_name
       FROM invites i JOIN organizations o ON o.id = i.org_id
      WHERE i.token_hash = $1 AND i.used_at IS NULL AND i.expires_at > now()`,
    [sha256(token)],
  );
  const invalidInvite = 'Este link é inválido ou expirou. Peça um novo ao administrador.';

  app.get('/invite/:token', async (c) => {
    const found = await deps.db.owner((tx) => invite(tx, c.req.param('token')));
    if (!found) throw new HttpError(404, invalidInvite);
    return c.json({ email: found.email, orgName: found.org_name, role: found.role, purpose: found.purpose });
  });

  app.post('/invite/:token', async (c) => {
    signupLimit(clientIp(c, deps.config.trustProxy));
    const data = await body(c, z.object({ name: z.string().trim().max(200).optional(), password }));
    const hash = await hashPassword(data.password);
    await deps.db.owner(async (tx) => {
      const found = await invite(tx, c.req.param('token'));
      if (!found) throw new HttpError(404, invalidInvite);
      let userId: string;
      if (found.purpose === 'reset') {
        const user = await tx.one<{ id: string }>(
          'UPDATE users SET password_hash = $1 WHERE org_id = $2 AND email = $3 AND active RETURNING id',
          [hash, found.org_id, found.email]);
        if (!user) throw new HttpError(404, invalidInvite);
        userId = user.id;
        await tx.query('DELETE FROM sessions WHERE user_id = $1', [userId]);
      } else {
        if (!data.name) throw new HttpError(400, 'Informe seu nome.');
        if (await tx.one('SELECT 1 FROM users WHERE email = $1', [found.email])) {
          throw new HttpError(409, 'Já existe uma conta com este e-mail.');
        }
        const user = await tx.one<{ id: string }>(
          'INSERT INTO users (org_id, email, name, role, password_hash) VALUES ($1,$2,$3,$4,$5) RETURNING id',
          [found.org_id, found.email, data.name, found.role, hash]);
        userId = user!.id;
      }
      await tx.query('UPDATE invites SET used_at = now() WHERE id = $1', [found.id]);
      await audit(tx, { orgId: found.org_id, userId }, found.purpose === 'reset' ? 'redefiniu senha' : 'aceitou convite', 'usuário', userId);
      await startSession(deps, c, tx, userId);
    });
    return c.json({ ok: true });
  });

  app.get('/me', requireSession(deps), async (c) => {
    const s = c.get('session');
    const org = await deps.db.org(s.orgId, (tx) => tx.one('SELECT id, name, kind, ai_provider FROM organizations'));
    const permissions = (Object.keys(PERMISSIONS) as Permission[]).filter((p) => (PERMISSIONS[p] as string[]).includes(s.role));
    return c.json({
      user: { id: s.userId, name: s.name, email: s.email, role: s.role, registration: s.registration },
      org, permissions, csrf: s.csrf,
      // Sem chaves nem URLs completas: só o necessário para decidir a autorização.
      ai: { providers: deps.config.aiProviders.map(({ id, label, model, host }) => ({ id, label, model, host })) },
      ocr: { enabled: deps.config.ocr.engine !== 'off' },
    });
  });

  app.post('/logout', requireSession(deps), async (c) => {
    await deps.db.owner((tx) => tx.query('DELETE FROM sessions WHERE token_hash = $1', [c.get('session').tokenHash]));
    deleteCookie(c, COOKIE, { path: '/' });
    return c.json({ ok: true });
  });

  return app;
}
