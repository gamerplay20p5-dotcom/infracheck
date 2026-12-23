import { Hono } from 'hono';
import { z } from 'zod';
import { audit, authorize, body, HttpError, idParam, isoDate, notFound, optionalDate, optionalId, optionalText, scoped, text, type Deps, type Env } from '../http.js';
import { attribute, METHODS, type Method } from '../../shared/catalog.js';
import { LOCATION_KINDS, type LocationKind } from '../../shared/labels.js';
import { isUnit } from '../../shared/units.js';

const KINDS = Object.keys(LOCATION_KINDS) as [LocationKind, ...LocationKind[]];

const locationSchema = z.object({
  name: text(),
  notes: optionalText(),
  responsibleId: optionalId,
});

const observationSchema = z.object({
  attributeKey: z.string(),
  value: z.union([z.number(), z.boolean(), z.string().max(60)]),
  unit: optionalText(30),
  method: z.enum(Object.keys(METHODS) as [Method, ...Method[]]),
  observedAt: isoDate,
  validUntil: optionalDate,
  notes: optionalText(),
  evidenceDocumentId: optionalId,
  supersedesId: optionalId,
});

export const OBSERVATION_SELECT = `
  SELECT o.id, o.room_id AS "roomId", o.attribute_key AS "attributeKey", o.value, o.unit, o.method,
         o.observed_at AS "observedAt", o.valid_until AS "validUntil", o.notes, o.status,
         o.evidence_document_id AS "evidenceDocumentId", d.title AS "evidenceTitle", o.retired_reason AS "retiredReason",
         o.created_at AS "createdAt", u.name AS "recordedBy", o.verified_at AS "verifiedAt", v.name AS "verifiedBy"
    FROM observations o
    LEFT JOIN documents d ON d.id = o.evidence_document_id
    LEFT JOIN users u ON u.id = o.created_by
    LEFT JOIN users v ON v.id = o.verified_by`;

export function infraRoutes(deps: Deps) {
  const app = new Hono<Env>();

  app.get('/locations', (c) => scoped(deps, c, async (tx) => c.json(await tx.query(
    `SELECT l.id, l.parent_id AS "parentId", l.kind, l.name, l.notes, l.responsible_id AS "responsibleId", u.name AS "responsibleName",
            (SELECT count(*)::int FROM observations o WHERE o.room_id = l.id AND o.status = 'active') AS observations
       FROM locations l LEFT JOIN users u ON u.id = l.responsible_id ORDER BY l.name`))));

  app.post('/locations', async (c) => {
    authorize(c, 'infra.write');
    const data = await body(c, locationSchema.extend({ kind: z.enum(KINDS), parentId: optionalId }));
    return scoped(deps, c, async (tx, s) => {
      if (data.parentId) {
        const parent = await tx.one<{ kind: LocationKind }>('SELECT kind FROM locations WHERE id = $1', [data.parentId]);
        if (!parent) notFound();
        if (KINDS.indexOf(parent.kind) >= KINDS.indexOf(data.kind)) {
          throw new HttpError(400, `${LOCATION_KINDS[data.kind]} não pode ficar dentro de ${LOCATION_KINDS[parent.kind].toLowerCase()}.`);
        }
      } else if (data.kind !== 'facility') {
        throw new HttpError(400, 'Escolha onde este item fica.');
      }
      const row = await tx.one<{ id: string }>(
        'INSERT INTO locations (org_id, parent_id, kind, name, notes, responsible_id) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id',
        [s.orgId, data.parentId, data.kind, data.name, data.notes, data.responsibleId]);
      await audit(tx, s, 'criou', 'ambiente', row!.id, { nome: data.name, tipo: data.kind });
      return c.json(row, 201);
    });
  });

  app.patch('/locations/:id', async (c) => {
    authorize(c, 'infra.write');
    const id = idParam(c);
    const data = await body(c, locationSchema);
    return scoped(deps, c, async (tx, s) => {
      const row = await tx.one('UPDATE locations SET name = $1, notes = $2, responsible_id = $3 WHERE id = $4 RETURNING id',
        [data.name, data.notes, data.responsibleId, id]);
      if (!row) notFound();
      await audit(tx, s, 'editou', 'ambiente', id, data);
      return c.json({ ok: true });
    });
  });

  app.get('/rooms/:id', (c) => {
    const id = idParam(c);
    return scoped(deps, c, async (tx) => {
      const room = await tx.one(
        `SELECT l.id, l.name, l.notes, l.responsible_id AS "responsibleId", u.name AS "responsibleName"
           FROM locations l LEFT JOIN users u ON u.id = l.responsible_id WHERE l.id = $1 AND l.kind = 'room'`, [id]);
      if (!room) notFound();
      const path = await tx.query(
        `WITH RECURSIVE up AS (
           SELECT id, parent_id, kind, name, 0 AS depth FROM locations WHERE id = $1
           UNION ALL SELECT l.id, l.parent_id, l.kind, l.name, up.depth + 1 FROM locations l JOIN up ON l.id = up.parent_id
         ) SELECT id, kind, name FROM up ORDER BY depth DESC`, [id]);
      const observations = await tx.query(`${OBSERVATION_SELECT} WHERE o.room_id = $1 ORDER BY o.created_at DESC`, [id]);
      const documents = await tx.query(
        `SELECT id, kind, title, mime, created_at AS "createdAt" FROM documents WHERE location_id = $1 ORDER BY created_at DESC`, [id]);
      return c.json({ room, path, observations, documents });
    });
  });

  app.post('/rooms/:id/observations', async (c) => {
    authorize(c, 'infra.write');
    const roomId = idParam(c);
    const data = await body(c, observationSchema);
    const attr = attribute(data.attributeKey);
    if (!attr) throw new HttpError(400, 'Item de infraestrutura desconhecido.');
    let unit: string | null = null;
    if (attr.type === 'number') {
      if (typeof data.value !== 'number' || !Number.isFinite(data.value)) throw new HttpError(400, 'Informe um valor numérico.');
      if (!data.unit || !isUnit(attr.unitFamily!, data.unit)) throw new HttpError(400, 'Unidade inválida para este item.');
      unit = data.unit;
    } else if (attr.type === 'boolean') {
      if (typeof data.value !== 'boolean') throw new HttpError(400, 'Informe sim ou não.');
    } else if (typeof data.value !== 'string' || !attr.options!.includes(data.value)) {
      throw new HttpError(400, 'Opção inválida.');
    }
    if (data.validUntil && data.validUntil < data.observedAt) throw new HttpError(400, 'A validade não pode ser anterior à verificação.');
    return scoped(deps, c, async (tx, s) => {
      if (!(await tx.one(`SELECT 1 FROM locations WHERE id = $1 AND kind = 'room'`, [roomId]))) notFound();
      if (data.supersedesId) {
        const old = await tx.one(
          `UPDATE observations SET status = 'superseded' WHERE id = $1 AND room_id = $2 AND attribute_key = $3 AND status = 'active' RETURNING id`,
          [data.supersedesId, roomId, data.attributeKey]);
        if (!old) throw new HttpError(409, 'A observação substituída não está mais ativa.');
      }
      const row = await tx.one<{ id: string }>(
        `INSERT INTO observations (org_id, room_id, attribute_key, value, unit, method, observed_at, valid_until, notes, evidence_document_id, supersedes_id, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
        [s.orgId, roomId, data.attributeKey, JSON.stringify(data.value), unit, data.method, data.observedAt, data.validUntil,
          data.notes, data.evidenceDocumentId, data.supersedesId, s.userId]);
      await audit(tx, s, 'registrou observação', 'ambiente', roomId, { item: attr.label, valor: data.value, unidade: unit, metodo: data.method });
      return c.json(row, 201);
    });
  });

  app.post('/observations/:id/verify', async (c) => {
    authorize(c, 'observation.verify');
    const id = idParam(c);
    return scoped(deps, c, async (tx, s) => {
      const row = await tx.one<{ method: Method }>(`SELECT method FROM observations WHERE id = $1 AND status = 'active'`, [id]);
      if (!row) notFound();
      if (row.method === 'foto' || row.method === 'declaracao') {
        throw new HttpError(409, 'Foto e declaração não são verificáveis como evidência. Registre uma medição, projeto ou laudo.');
      }
      await tx.query('UPDATE observations SET verified_by = $1, verified_at = now() WHERE id = $2', [s.userId, id]);
      await audit(tx, s, 'verificou observação', 'observação', id, { registro: s.registration });
      return c.json({ ok: true });
    });
  });

  app.post('/observations/:id/retire', async (c) => {
    authorize(c, 'infra.write');
    const id = idParam(c);
    const { reason } = await body(c, z.object({ reason: text(500) }));
    return scoped(deps, c, async (tx, s) => {
      const row = await tx.one(`UPDATE observations SET status = 'retired', retired_reason = $1 WHERE id = $2 AND status = 'active' RETURNING id`, [reason, id]);
      if (!row) notFound();
      await audit(tx, s, 'retirou observação', 'observação', id, { motivo: reason });
      return c.json({ ok: true });
    });
  });

  return app;
}
