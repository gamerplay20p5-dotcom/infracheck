import { Hono } from 'hono';
import { z } from 'zod';
import { newToken, sha256 } from '../auth.js';
import { audit, authorize, body, HttpError, idParam, notFound, optionalText, parse, scoped, text, type Deps, type Env } from '../http.js';
import { ROLES, type Role } from '../../shared/labels.js';

const role = z.enum(Object.keys(ROLES) as [Role, ...Role[]]);

export function orgRoutes(deps: Deps) {
  const app = new Hono<Env>();

  app.get('/users', (c) => scoped(deps, c, async (tx, s) => {
    const users = await tx.query(
      'SELECT id, name, email, role, professional_registration AS registration, active FROM users ORDER BY name');
    // Perfis sem gestão veem só o necessário para atribuir responsáveis.
    return c.json(s.role === 'admin' ? users : (users as { id: string; name: string; role: string; active: boolean }[])
      .map(({ id, name, role, active }) => ({ id, name, role, active })));
  }));

  app.patch('/profile', async (c) => {
    const data = await body(c, z.object({ name: text(), registration: optionalText(80) }));
    return scoped(deps, c, async (tx, s) => {
      await tx.query('UPDATE users SET name = $1, professional_registration = $2 WHERE id = $3', [data.name, data.registration, s.userId]);
      await audit(tx, s, 'atualizou perfil', 'usuário', s.userId, { registro: data.registration });
      return c.json({ ok: true });
    });
  });

  app.patch('/users/:id', async (c) => {
    authorize(c, 'org.manage');
    const id = idParam(c);
    const data = await body(c, z.object({ role, active: z.boolean() }));
    return scoped(deps, c, async (tx, s) => {
      if (id === s.userId && (data.role !== 'admin' || !data.active)) {
        throw new HttpError(409, 'Você não pode remover o próprio acesso de administrador.');
      }
      const updated = await tx.one('UPDATE users SET role = $1, active = $2 WHERE id = $3 RETURNING id', [data.role, data.active, id]);
      if (!updated) notFound();
      await audit(tx, s, 'alterou acesso', 'usuário', id, data);
      return c.json({ ok: true });
    });
  });

  /** Convites e redefinições geram um link de uso único que o administrador entrega ao destinatário. */
  app.post('/invites', async (c) => {
    authorize(c, 'org.manage');
    const data = await body(c, z.object({
      email: z.email().max(200).transform((v) => v.toLowerCase()),
      role,
      purpose: z.enum(['invite', 'reset']).default('invite'),
    }));
    return scoped(deps, c, async (tx, s) => {
      const existing = await tx.one('SELECT id FROM users WHERE email = $1', [data.email]);
      if (data.purpose === 'reset' && !existing) notFound();
      if (data.purpose === 'invite' && existing) throw new HttpError(409, 'Esta pessoa já tem conta na instituição.');
      const token = newToken();
      await tx.query('DELETE FROM invites WHERE email = $1 AND used_at IS NULL', [data.email]);
      await tx.query(
        `INSERT INTO invites (org_id, purpose, email, role, token_hash, expires_at) VALUES ($1,$2,$3,$4,$5, now() + interval '3 days')`,
        [s.orgId, data.purpose, data.email, data.role, sha256(token)]);
      await audit(tx, s, data.purpose === 'reset' ? 'gerou redefinição de senha' : 'convidou', 'usuário', null, { email: data.email, role: data.role });
      return c.json({ path: `/convite/${token}` }, 201);
    });
  });

  app.patch('/org', async (c) => {
    authorize(c, 'org.manage');
    const data = await body(c, z.object({ name: text(), aiProvider: z.enum(['anthropic', 'openai', 'gemini', 'local']).nullable() }));
    if (data.aiProvider && !deps.config.aiProviders.some((p) => p.id === data.aiProvider)) {
      throw new HttpError(409, 'Este provedor não está configurado no servidor.');
    }
    return scoped(deps, c, async (tx, s) => {
      await tx.query('UPDATE organizations SET name = $1, ai_provider = $2', [data.name, data.aiProvider]);
      await audit(tx, s, 'alterou configurações', 'instituição', s.orgId, data);
      return c.json({ ok: true });
    });
  });

  /** Portabilidade: exporta todos os registros da instituição (originais dos arquivos à parte). */
  app.get('/export', (c) => {
    authorize(c, 'org.manage');
    return scoped(deps, c, async (tx, s) => {
      const tables = [
        'organizations', 'locations', 'observations', 'equipment_models', 'documents', 'document_pages', 'requirements',
        'extraction_jobs', 'ocr_runs', 'ocr_pages', 'procurement_requests', 'request_events', 'evaluations', 'opinions', 'pending_items', 'audit_events',
      ];
      const data: Record<string, unknown> = { exportedAt: new Date().toISOString() };
      for (const t of tables) data[t] = await tx.query(`SELECT * FROM ${t}`);
      data.users = await tx.query('SELECT id, name, email, role, professional_registration, active, created_at FROM users');
      await audit(tx, s, 'exportou dados', 'instituição', s.orgId);
      c.header('Content-Disposition', 'attachment; filename="infracheck-dados.json"');
      return c.json(data);
    });
  });

  app.get('/audit', (c) => {
    authorize(c, 'audit.read');
    const { before } = parse(z.object({ before: z.coerce.number().int().positive().optional() }), c.req.query());
    return scoped(deps, c, async (tx) => c.json(await tx.query(
      `SELECT a.id, a.action, a.entity, a.entity_id AS "entityId", a.details, a.at, u.name AS "userName"
         FROM audit_events a LEFT JOIN users u ON u.id = a.user_id
        WHERE ($1::bigint IS NULL OR a.id < $1) ORDER BY a.id DESC LIMIT 100`, [before ?? null])));
  });

  app.get('/references', (c) => scoped(deps, c, async (tx) => c.json(await tx.query(
    'SELECT id, category, type, priority, title, url, purpose FROM reference_sources ORDER BY id'))));

  return app;
}
