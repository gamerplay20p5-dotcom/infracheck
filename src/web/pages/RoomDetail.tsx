import { useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { api, useLoad } from '../api';
import { Back, Dialog, Empty, ErrorNote, Field, Form, Loading, orNull, Page, str, Tag, useAction, useSession } from '../ui';
import type { RequestRow } from './Requests';
import type { Model } from './Equipment';
import { attribute, ATTRIBUTES, CHECKLISTS, DOMAINS, METHODS, type Domain, type Method } from '../../shared/catalog';
import { formatDate, formatValue, optionLabel } from '../../shared/format';
import { parseNumber, unitsOf } from '../../shared/units';

interface Observation {
  id: string; attributeKey: string; value: unknown; unit: string | null; method: Method; observedAt: string; validUntil: string | null;
  notes: string | null; status: 'active' | 'superseded' | 'retired'; evidenceDocumentId: string | null; evidenceTitle: string | null;
  recordedBy: string; verifiedBy: string | null; retiredReason: string | null;
}
interface Data {
  room: { id: string; name: string; notes: string | null; responsibleName: string | null };
  path: { id: string; name: string }[];
  observations: Observation[];
  documents: { id: string; kind: string; title: string; mime: string; createdAt: string }[];
}

const todayLocal = () => new Date().toLocaleDateString('en-CA');

export function AttributeSelect({ value, onChange }: { value: string; onChange: (key: string) => void }) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} name="attributeKey">
      {(Object.keys(DOMAINS) as Domain[]).map((d) => (
        <optgroup key={d} label={DOMAINS[d]}>
          {ATTRIBUTES.filter((a) => a.domain === d).map((a) => <option key={a.key} value={a.key}>{a.label}</option>)}
        </optgroup>
      ))}
    </select>
  );
}

function ObservationForm({ roomId, data, initialKey, supersedes, onDone }: {
  roomId: string; data: Data; initialKey: string; supersedes?: Observation; onDone: () => void;
}) {
  const [key, setKey] = useState(initialKey);
  const attr = attribute(key)!;
  return (
    <Form submit="Salvar registro" onSubmit={async (d) => {
      let value: unknown = str(d, 'value');
      if (attr.type === 'boolean') value = value === 'true';
      if (attr.type === 'number') {
        value = parseNumber(str(d, 'value'));
        if (value === null) throw new Error('Informe um número, por exemplo 1200 ou 2,5.');
      }
      // Foto tirada em campo vira documento de evidência vinculado à sala.
      let evidence = orNull(d, 'evidence');
      const photo = d.get('photo');
      if (photo instanceof File && photo.size > 0) {
        const form = new FormData();
        form.set('kind', 'foto');
        form.set('title', `${attr.label} – ${data.room.name} – ${formatDate(str(d, 'observedAt'))}`);
        form.set('locationId', roomId);
        form.set('file', photo);
        evidence = (await api<{ id: string }>('POST', '/documents', form)).id;
      }
      await api('POST', `/rooms/${roomId}/observations`, {
        attributeKey: key, value, unit: orNull(d, 'unit'), method: str(d, 'method'), observedAt: str(d, 'observedAt'),
        validUntil: orNull(d, 'validUntil'), notes: orNull(d, 'notes'), evidenceDocumentId: evidence, supersedesId: supersedes?.id ?? null,
      });
      onDone();
    }}>
      <Field label="Item">{supersedes ? <input value={attr.label} readOnly /> : <AttributeSelect value={key} onChange={setKey} />}</Field>
      <div className="grid2" key={key}>
        {attr.type === 'number' && (
          <>
            <Field label="Valor encontrado"><input name="value" inputMode="decimal" required autoComplete="off" /></Field>
            <Field label="Unidade">
              <select name="unit" defaultValue={attr.defaultUnit}>{unitsOf(attr.unitFamily!).map((u) => <option key={u}>{u}</option>)}</select>
            </Field>
          </>
        )}
        {attr.type === 'boolean' && (
          <Field label="Existe na sala?"><select name="value" required defaultValue=""><option value="" disabled>Escolha</option><option value="true">Sim</option><option value="false">Não</option></select></Field>
        )}
        {attr.type === 'enum' && (
          <Field label="Valor encontrado"><select name="value">{attr.options!.map((o) => <option key={o} value={o}>{optionLabel(o)}</option>)}</select></Field>
        )}
        <Field label="Como foi obtido" hint={`Aceitos como evidência: ${attr.methods.map((m) => METHODS[m].toLowerCase()).join('; ')}.`}>
          <select name="method" defaultValue={attr.methods[0]}>{Object.entries(METHODS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        </Field>
        <Field label="Data da verificação"><input type="date" name="observedAt" required defaultValue={todayLocal()} max={todayLocal()} /></Field>
        <Field label="Válido até" hint="Se o laudo ou a medição tiver validade."><input type="date" name="validUntil" /></Field>
      </div>
      <Field label="Foto do local" hint="Serve como apoio visual; não substitui medição ou laudo."><input type="file" name="photo" accept="image/jpeg,image/png,image/webp" capture="environment" /></Field>
      <Field label="Ou documento já enviado">
        <select name="evidence" defaultValue="">
          <option value="">Nenhum</option>
          {data.documents.map((doc) => <option key={doc.id} value={doc.id}>{doc.title}</option>)}
        </select>
      </Field>
      <Field label="Notas"><textarea name="notes" /></Field>
    </Form>
  );
}

export function RoomDetail() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const { can } = useSession();
  const { data, error, reload } = useLoad<Data>(`/rooms/${id}`);
  const requests = useLoad<RequestRow[]>('/requests');
  const models = useLoad<Model[]>('/models');
  const requested = params.get('item');
  const [dialog, setDialog] = useState<{ key: string; supersedes?: Observation } | null>(
    requested && attribute(requested) ? { key: requested } : null);
  const [retiring, setRetiring] = useState<Observation | null>(null);
  const [history, setHistory] = useState(false);
  const action = useAction();
  if (!data) return <Loading error={error} />;

  const active = data.observations.filter((o) => o.status === 'active');
  const old = data.observations.filter((o) => o.status !== 'active');
  // Lista de vistoria: o que os processos destinados a esta sala ainda precisam.
  const planned = new Set((requests.data ?? []).filter((r) => r.roomId === id && r.stage !== 'concluido' && r.stage !== 'cancelado').map((r) => r.modelId));
  const families = new Set((models.data ?? []).filter((m) => planned.has(m.id)).map((m) => m.family));
  const observed = new Set(active.map((o) => o.attributeKey));
  const toInspect = [...new Set([...families].flatMap((f) => CHECKLISTS[f]))].filter((k) => !observed.has(k));
  const write = can('infra.write');
  const done = () => { setDialog(null); void reload(); };

  return (
    <Page
      title={data.room.name}
      crumbs={<><Back to="/ambientes">Ambientes</Back> / {data.path.slice(0, -1).map((p) => p.name).join(' / ')}</>}
      actions={write && <button className="primary" onClick={() => setDialog({ key: 'energia.tensao' })}>Registrar observação</button>}
    >
      <div className="stack lg">
        {(data.room.notes || data.room.responsibleName) && <p className="muted">{data.room.responsibleName && `Responsável: ${data.room.responsibleName}. `}{data.room.notes}</p>}
        <ErrorNote error={action.error} />
        {!active.length ? <Empty title="Nada registrado nesta sala">Registre medidas, projetos, laudos e fotos durante a vistoria.</Empty> : (
          <div className="table-wrap">
            <table className="cards">
              <thead><tr><th>Item</th><th>Valor</th><th>Como e quando</th><th>Verificação</th><th /></tr></thead>
              <tbody>
                {active.map((o) => (
                  <tr key={o.id}>
                    <td><strong>{attribute(o.attributeKey)?.label}</strong>{o.notes && <div className="small muted">{o.notes}</div>}</td>
                    <td data-label="Valor"><span className="value">{formatValue(o.value, o.unit)}</span></td>
                    <td data-label="Origem">
                      {METHODS[o.method]}, {formatDate(o.observedAt)}
                      <div className="small muted">por {o.recordedBy}{o.validUntil && `, válido até ${formatDate(o.validUntil)}`}</div>
                      {o.evidenceDocumentId && <a className="small" href={`/api/documents/${o.evidenceDocumentId}/file`} target="_blank" rel="noreferrer">{o.evidenceTitle}</a>}
                    </td>
                    <td data-label="Verificação">
                      {o.verifiedBy ? <Tag tone="consistente">Verificado por {o.verifiedBy}</Tag>
                        : o.method === 'foto' || o.method === 'declaracao' ? <Tag tone="desconhecido">Só triagem</Tag>
                          : <Tag tone="desconhecido">Não verificado</Tag>}
                      {!o.verifiedBy && can('observation.verify') && o.method !== 'foto' && o.method !== 'declaracao' && (
                        <div><button disabled={action.busy} onClick={() => action.run(async () => { await api('POST', `/observations/${o.id}/verify`); await reload(); })}>Confirmar verificação</button></div>
                      )}
                    </td>
                    <td>{write && <div className="row"><button onClick={() => setDialog({ key: o.attributeKey, supersedes: o })}>Atualizar</button><button className="link" onClick={() => setRetiring(o)}>Retirar</button></div>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {toInspect.length > 0 && (
          <div className="sheet">
            <h2>Falta vistoriar para os processos desta sala</h2>
            <div className="chips">{toInspect.map((k) => <button key={k} disabled={!write} onClick={() => setDialog({ key: k })}>{attribute(k)!.label}</button>)}</div>
          </div>
        )}

        {old.length > 0 && (
          <div>
            <button className="link" aria-expanded={history} onClick={() => setHistory(!history)}>{history ? 'Ocultar' : 'Ver'} histórico ({old.length})</button>
            {history && (
              <ul>
                {old.map((o) => (
                  <li key={o.id} className="small">
                    {attribute(o.attributeKey)?.label}: {formatValue(o.value, o.unit)}, {formatDate(o.observedAt)}, por {o.recordedBy} — {o.status === 'superseded' ? 'substituído' : `retirado: ${o.retiredReason}`}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
      {dialog && (
        <Dialog title={dialog.supersedes ? 'Atualizar registro' : 'Registrar observação'} onClose={() => setDialog(null)}>
          <ObservationForm roomId={id!} data={data} initialKey={dialog.key} supersedes={dialog.supersedes} onDone={done} />
        </Dialog>
      )}
      {retiring && (
        <Dialog title="Retirar registro" onClose={() => setRetiring(null)}>
          <Form submit="Retirar" onSubmit={async (d) => {
            await api('POST', `/observations/${retiring.id}/retire`, { reason: str(d, 'reason') });
            setRetiring(null);
            await reload();
          }}>
            <Field label="Motivo" hint="O registro continua no histórico."><input name="reason" required /></Field>
          </Form>
        </Dialog>
      )}
    </Page>
  );
}
