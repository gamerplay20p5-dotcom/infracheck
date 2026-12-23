import { useState } from 'react';
import { useLoad } from '../api';
import { Loading, Page, Tag } from '../ui';

interface Ref { id: string; category: string; type: string; priority: string; title: string; url: string; purpose: string }

export function References() {
  const { data, error } = useLoad<Ref[]>('/references');
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('');
  const categories = [...new Set(data?.map((r) => r.category) ?? [])];
  const shown = (data ?? []).filter((r) => (!category || r.category === category)
    && `${r.id} ${r.title} ${r.purpose}`.toLowerCase().includes(query.toLowerCase()));
  return (
    <Page title="Referências">
      <div className="stack">
        <div className="note warn">Fontes localizadas por pesquisa, não verificadas. Confira vigência, licença e aplicabilidade antes de usar. Nenhum valor daqui entra automaticamente nas avaliações.</div>
        {!data ? <Loading error={error} /> : (
          <>
            <div className="grid2">
              <input type="search" aria-label="Buscar" placeholder="Buscar por título, código ou assunto" value={query} onChange={(e) => setQuery(e.target.value)} />
              <select aria-label="Categoria" value={category} onChange={(e) => setCategory(e.target.value)}>
                <option value="">Todas as categorias</option>
                {categories.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </div>
            <p className="muted small">{shown.length} de {data.length} referências</p>
            <div className="table-wrap">
              <table className="cards">
                <tbody>
                  {shown.map((r) => (
                    <tr key={r.id}>
                      <td><a href={r.url} target="_blank" rel="noreferrer noopener">{r.title}</a><div className="small muted">{r.purpose}</div></td>
                      <td data-label="Código">{r.id} <Tag>{r.priority}</Tag></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
    </Page>
  );
}
