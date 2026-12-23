import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, useLoad } from '../api';
import { Dialog, Empty, Field, Form, Loading, orNull, Page, str, useSession } from '../ui';
import { LOCATION_KINDS, type LocationKind } from '../../shared/labels';

export interface Location {
  id: string; parentId: string | null; kind: LocationKind; name: string; notes: string | null;
  responsibleId: string | null; responsibleName: string | null; observations: number;
}

export function roomOptions(locations: Location[]) {
  const byId = new Map(locations.map((l) => [l.id, l]));
  const path = (l: Location): string => (l.parentId && byId.get(l.parentId) ? `${path(byId.get(l.parentId)!)} / ` : '') + l.name;
  return locations.filter((l) => l.kind === 'room').map((l) => ({ id: l.id, path: path(l) })).sort((a, b) => a.path.localeCompare(b.path, 'pt-BR'));
}

const KINDS = Object.keys(LOCATION_KINDS) as LocationKind[];

function LocationForm({ parent, item, onDone }: { parent: Location | null; item?: Location; onDone: () => void }) {
  const users = useLoad<{ id: string; name: string; active: boolean }[]>('/users');
  const kinds = parent ? KINDS.slice(KINDS.indexOf(parent.kind) + 1) : (['facility'] as LocationKind[]);
  if (!users.data) return <Loading error={users.error} />;
  return (
    <Form submit={item ? 'Salvar' : 'Cadastrar'} onSubmit={async (d) => {
      const payload = { name: str(d, 'name'), notes: orNull(d, 'notes'), responsibleId: orNull(d, 'responsibleId') };
      if (item) await api('PATCH', `/locations/${item.id}`, payload);
      else await api('POST', '/locations', { ...payload, kind: str(d, 'kind'), parentId: parent?.id ?? null });
      onDone();
    }}>
      {parent && <p className="muted">Dentro de {parent.name}</p>}
      {!item && (
        <Field label="Tipo" hint="Pule níveis que não existirem, como prédio ou andar.">
          <select name="kind" defaultValue={kinds[0]}>{kinds.map((k) => <option key={k} value={k}>{LOCATION_KINDS[k]}</option>)}</select>
        </Field>
      )}
      <Field label="Nome"><input name="name" required defaultValue={item?.name} /></Field>
      <Field label="Responsável">
        <select name="responsibleId" defaultValue={item?.responsibleId ?? ''}>
          <option value="">Não definido</option>
          {users.data.filter((u) => u.active).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
        </select>
      </Field>
      <Field label="Observações"><textarea name="notes" defaultValue={item?.notes ?? ''} /></Field>
    </Form>
  );
}

export function Rooms() {
  const { can } = useSession();
  const { data, error, reload } = useLoad<Location[]>('/locations');
  const [dialog, setDialog] = useState<{ parent: Location | null; item?: Location } | null>(null);
  const write = can('infra.write');
  const tree = (parentId: string | null) => {
    const items = data!.filter((l) => l.parentId === parentId);
    if (!items.length) return null;
    return (
      <ul className="tree">
        {items.map((l) => (
          <li key={l.id}>
            <div className="node">
              <span className="grow">
                {l.kind === 'room' ? <Link to={`/ambientes/${l.id}`}><strong>{l.name}</strong></Link> : <strong>{l.name}</strong>}
                <span className="small muted"> {LOCATION_KINDS[l.kind]}{l.kind === 'room' && `, ${l.observations} registro(s)`}{l.responsibleName && `, ${l.responsibleName}`}</span>
              </span>
              {write && <button className="link" onClick={() => setDialog({ parent: data!.find((p) => p.id === l.parentId) ?? null, item: l })}>Editar</button>}
              {write && l.kind !== 'room' && <button onClick={() => setDialog({ parent: l })} aria-label={`Adicionar dentro de ${l.name}`}>Adicionar</button>}
            </div>
            {tree(l.id)}
          </li>
        ))}
      </ul>
    );
  };
  const add = write && <button className="primary" onClick={() => setDialog({ parent: null })}>Nova unidade</button>;
  return (
    <Page title="Ambientes" actions={data?.length ? add : null}>
      {!data ? <Loading error={error} /> : !data.length ? (
        <Empty title="Nenhum ambiente cadastrado" action={add}>Comece pela unidade hospitalar e adicione setores e salas dentro dela.</Empty>
      ) : <div className="sheet">{tree(null)}</div>}
      {dialog && (
        <Dialog title={dialog.item ? 'Editar ambiente' : 'Novo ambiente'} onClose={() => setDialog(null)}>
          <LocationForm {...dialog} onDone={() => { setDialog(null); void reload(); }} />
        </Dialog>
      )}
    </Page>
  );
}
