import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, useLoad } from '../api';
import { Dialog, Empty, Field, Form, Loading, orNull, Page, str, Tag, useSession } from '../ui';
import { formatDate, formatMoney } from '../../shared/format';
import { STAGES, type Stage } from '../../shared/labels';
import { roomOptions, type Location } from './Rooms';
import type { Model } from './Equipment';

export interface RequestRow {
  id: string; title: string; modelId: string; roomId: string; quantity: number; unitPrice: number | null; stage: Stage; ownerId: string;
  ownerName: string; targetDate: string | null; manufacturer: string; model: string; variant: string | null; roomName: string;
  summary: { blocking: number; headline: string } | null; openPending: number; hasException: boolean;
}

export function RequestForm({ initial, onDone }: { initial?: RequestRow; onDone: (id: string) => void }) {
  const models = useLoad<Model[]>('/models');
  const locations = useLoad<Location[]>('/locations');
  const users = useLoad<{ id: string; name: string; active: boolean }[]>('/users');
  if (!models.data || !locations.data || !users.data) return <Loading error={models.error ?? locations.error} />;
  const rooms = roomOptions(locations.data);
  if (!models.data.length || !rooms.length) {
    return <p>Antes, cadastre ao menos <Link to="/equipamentos">um equipamento</Link> e <Link to="/ambientes">uma sala</Link>.</p>;
  }
  return (
    <Form submit={initial ? 'Salvar alterações' : 'Abrir processo'} onSubmit={async (d) => {
      const payload = {
        title: str(d, 'title'), modelId: str(d, 'modelId'), roomId: str(d, 'roomId'), quantity: Number(str(d, 'quantity')),
        unitPrice: str(d, 'unitPrice') ? Number(str(d, 'unitPrice')) : null, targetDate: orNull(d, 'targetDate'), ownerId: orNull(d, 'ownerId'),
      };
      const res = initial
        ? await api('PATCH', `/requests/${initial.id}`, payload).then(() => ({ id: initial.id }))
        : await api<{ id: string }>('POST', '/requests', payload);
      onDone(res.id);
    }}>
      <Field label="Título do processo"><input name="title" required defaultValue={initial?.title} placeholder="Autoclave para o centro de material" /></Field>
      <Field label="Equipamento">
        <select name="modelId" required defaultValue={initial?.modelId}>
          {models.data.map((m) => <option key={m.id} value={m.id}>{m.manufacturer} {m.model}{m.variant ? ` (${m.variant})` : ''}</option>)}
        </select>
      </Field>
      <Field label="Sala de destino">
        <select name="roomId" required defaultValue={initial?.roomId}>
          {rooms.map((r) => <option key={r.id} value={r.id}>{r.path}</option>)}
        </select>
      </Field>
      <div className="grid2">
        <Field label="Quantidade"><input name="quantity" type="number" min={1} required defaultValue={initial?.quantity ?? 1} /></Field>
        <Field label="Preço unitário previsto (R$)" hint="Deixe em branco se ainda não houver."><input name="unitPrice" type="number" min={0} step="0.01" defaultValue={initial?.unitPrice ?? ''} /></Field>
        <Field label="Data desejada"><input name="targetDate" type="date" defaultValue={initial?.targetDate ?? ''} /></Field>
        <Field label="Responsável">
          <select name="ownerId" defaultValue={initial?.ownerId ?? ''}>
            {!initial && <option value="">Eu</option>}
            {users.data.filter((u) => u.active).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
          </select>
        </Field>
      </div>
    </Form>
  );
}

export function RequestList() {
  const { can } = useSession();
  const { data, error } = useLoad<RequestRow[]>('/requests');
  const [creating, setCreating] = useState(false);
  const navigate = useNavigate();
  const create = can('request.write') && <button className="primary" onClick={() => setCreating(true)}>Novo processo</button>;
  return (
    <Page title="Aquisições" actions={data?.length ? create : null}>
      {!data ? <Loading error={error} /> : !data.length ? (
        <Empty title="Nenhum processo de aquisição" action={create}>
          Abra um processo assim que surgir a necessidade, antes de pedir a compra.
        </Empty>
      ) : (
        <div className="table-wrap">
          <table className="cards">
            <thead><tr><th>Processo</th><th>Destino</th><th>Etapa</th><th>Situação da infraestrutura</th><th>Previsto</th></tr></thead>
            <tbody>
              {data.map((r) => (
                <tr key={r.id}>
                  <td><Link to={`/aquisicoes/${r.id}`}><strong>{r.title}</strong></Link><div className="small muted">{r.quantity} x {r.manufacturer} {r.model}</div></td>
                  <td data-label="Destino">{r.roomName}</td>
                  <td data-label="Etapa">{STAGES[r.stage]}{r.targetDate && <div className="small muted">para {formatDate(r.targetDate)}</div>}{r.hasException && <div><Tag tone="divergente">Exceção registrada</Tag></div>}</td>
                  <td data-label="Infraestrutura">
                    {!r.summary ? <Tag tone="desconhecido">Não avaliada</Tag> : r.summary.blocking
                      ? <Tag tone="divergente">{r.summary.blocking} item(ns) impeditivo(s)</Tag>
                      : <span>{r.summary.headline}</span>}
                    {r.openPending > 0 && <div className="small muted">{r.openPending} pendência(s) aberta(s)</div>}
                  </td>
                  <td data-label="Previsto">{r.unitPrice === null ? 'sem preço' : formatMoney(r.unitPrice * r.quantity)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {creating && <Dialog title="Novo processo" onClose={() => setCreating(false)}><RequestForm onDone={(id) => navigate(`/aquisicoes/${id}`)} /></Dialog>}
    </Page>
  );
}
