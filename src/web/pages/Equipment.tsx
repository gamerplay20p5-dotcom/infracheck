import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, useLoad } from '../api';
import { Dialog, Empty, Field, Form, Loading, orNull, Page, str, useSession } from '../ui';
import { FAMILIES, type Family } from '../../shared/catalog';

export interface Model {
  id: string; family: Family; manufacturer: string; model: string; variant: string | null; notes: string | null; approved: number; candidates: number;
}

export function EquipmentList() {
  const { can } = useSession();
  const { data, error } = useLoad<Model[]>('/models');
  const [creating, setCreating] = useState(false);
  const navigate = useNavigate();
  const add = can('equipment.write') && <button className="primary" onClick={() => setCreating(true)}>Novo equipamento</button>;
  return (
    <Page title="Equipamentos" actions={data?.length ? add : null}>
      {!data ? <Loading error={error} /> : !data.length ? (
        <Empty title="Nenhum equipamento cadastrado" action={add}>Cadastre o modelo exato que se pretende comprar. Nesta versão: autoclaves e analisadores laboratoriais.</Empty>
      ) : (
        <div className="table-wrap">
          <table className="cards">
            <thead><tr><th>Equipamento</th><th>Família</th><th>Requisitos revisados</th><th>Aguardando revisão</th></tr></thead>
            <tbody>
              {data.map((m) => (
                <tr key={m.id}>
                  <td><Link to={`/equipamentos/${m.id}`}><strong>{m.manufacturer} {m.model}</strong></Link>{m.variant && <div className="small muted">Variante {m.variant}</div>}</td>
                  <td data-label="Família">{FAMILIES[m.family]}</td>
                  <td data-label="Revisados">{m.approved}</td>
                  <td data-label="Aguardando revisão">{m.candidates}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {creating && (
        <Dialog title="Novo equipamento" onClose={() => setCreating(false)}>
          <Form submit="Cadastrar equipamento" onSubmit={async (d) => {
            const res = await api<{ id: string }>('POST', '/models', {
              family: str(d, 'family'), manufacturer: str(d, 'manufacturer'), model: str(d, 'model'), variant: orNull(d, 'variant'), notes: orNull(d, 'notes'),
            });
            navigate(`/equipamentos/${res.id}`);
          }}>
            <Field label="Família"><select name="family">{Object.entries(FAMILIES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
            <Field label="Fabricante"><input name="manufacturer" required /></Field>
            <Field label="Modelo"><input name="model" required /></Field>
            <Field label="Variante ou configuração" hint="Volume da câmara, tensão, com ou sem gerador de vapor. Requisitos mudam entre variantes."><input name="variant" /></Field>
            <Field label="Notas"><textarea name="notes" /></Field>
          </Form>
        </Dialog>
      )}
    </Page>
  );
}
