import { Link } from 'react-router-dom';
import { useLoad } from '../api';
import { Loading, Page } from '../ui';
import { formatMoney, formatNumber } from '../../shared/format';
import { FINDING_STATUS, STAGES, type FindingStatus, type Stage } from '../../shared/labels';

interface Data {
  total: number; byStage: Record<Stage, number>; findingCounts: Record<FindingStatus, number>; rooms: number; roomsEvaluated: number;
  models: number; exceptions: number; awaitingInstallation: number; notEvaluated: number;
  attention: { id: string; title: string; stage: Stage; roomName: string; blocking: number | null }[];
  investment: { equipment: number; equipmentMissing: number; adequacy: number; adequacyMissing: number };
  pending: { open: number; critical: number; overdue: number };
  indicators: { daysToConclude: number | null; concluded: number; daysToResolve: number | null };
}

function Bars({ rows }: { rows: { label: string; value: number; fill: string }[] }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <div className="bars">
      {rows.map((r) => (
        <div key={r.label} style={{ display: 'contents' }}>
          <span>{r.label}</span>
          <span><span className={`bar ${r.fill}`} style={{ display: 'block', width: `${(r.value / max) * 100}%` }} title={`${r.label}: ${r.value}`} /></span>
          <span className="n">{r.value}</span>
        </div>
      ))}
    </div>
  );
}

function GettingStarted({ data }: { data: Data }) {
  const steps = [
    { done: data.rooms > 0, to: '/ambientes', title: 'Cadastre a unidade e a sala de destino', text: 'Do hospital até a sala onde o equipamento vai ficar.' },
    { done: data.models > 0, to: '/equipamentos', title: 'Cadastre o equipamento e envie o manual', text: 'Fabricante, modelo, variante e o manual de pré-instalação.' },
    { done: data.total > 0, to: '/aquisicoes', title: 'Abra um processo de aquisição', text: 'O confronto entre exigências e sala aparece na avaliação.' },
  ];
  return (
    <div className="sheet">
      <h2>Para começar</h2>
      <ol className="stack">
        {steps.map((s) => (
          <li key={s.to}>
            <Link to={s.to}><strong>{s.title}</strong></Link> {s.done && <span className="tag s-consistente">Feito</span>}
            <div className="muted">{s.text}</div>
          </li>
        ))}
      </ol>
    </div>
  );
}

export function Dashboard() {
  const { data, error } = useLoad<Data>('/dashboard');
  if (!data) return <Page title="Painel"><Loading error={error} /></Page>;
  if (!data.total) return <Page title="Painel"><GettingStarted data={data} /></Page>;
  const open = data.total - data.byStage.concluido - data.byStage.cancelado;
  const inv = data.investment;
  return (
    <Page title="Painel" actions={<a className="btn" href="/api/pending.csv">Exportar pendências (CSV)</a>}>
      <div className="stack lg">
        <div className="figures">
          <div className="figure"><b>{open}</b>processos em andamento<div className="small muted">{data.notEvaluated} ainda sem avaliação</div></div>
          <div className="figure"><b>{data.pending.critical}</b>pendências impeditivas<div className="small muted">{data.pending.open} abertas, {data.pending.overdue} vencidas</div></div>
          <div className="figure"><b>{data.awaitingInstallation}</b>aguardando instalação<div className="small muted">{data.exceptions} processo(s) com exceção registrada</div></div>
          <div className="figure money"><b>{formatMoney(inv.equipment)}</b>em equipamentos previstos<div className="small muted">{inv.equipmentMissing ? `parcial: ${inv.equipmentMissing} sem preço` : 'todos com preço'}</div></div>
          <div className="figure money"><b>{formatMoney(inv.adequacy)}</b>em adequações estimadas<div className="small muted">{inv.adequacyMissing ? `parcial: ${inv.adequacyMissing} sem estimativa` : 'todas com estimativa'}</div></div>
        </div>

        <div className="sheet">
          <h2>Precisam de atenção</h2>
          {data.attention.length ? (
            <ul className="stack">
              {data.attention.map((a) => (
                <li key={a.id}>
                  <Link to={`/aquisicoes/${a.id}`}>{a.title}</Link>
                  <span className="muted"> — {a.roomName}, {STAGES[a.stage].toLowerCase()}: {a.blocking === null ? 'ainda não avaliado' : `${a.blocking} item(ns) impedem a conclusão`}</span>
                </li>
              ))}
            </ul>
          ) : <p className="muted">Nenhum processo aberto tem item impeditivo na última avaliação.</p>}
        </div>

        <div className="sheet">
          <h2>Itens avaliados nos processos abertos</h2>
          <Bars rows={(Object.keys(FINDING_STATUS) as FindingStatus[]).map((k) => ({ label: FINDING_STATUS[k], value: data.findingCounts[k], fill: `fill-${k}` }))} />
        </div>
        <div className="sheet">
          <h2>Processos por etapa</h2>
          <Bars rows={(Object.keys(STAGES) as Stage[]).map((k) => ({ label: STAGES[k], value: data.byStage[k], fill: 'fill-stage' }))} />
        </div>
        <div className="sheet">
          <h2>Indicadores</h2>
          <table>
            <tbody>
              <tr><td>Salas com alguma avaliação</td><td>{data.roomsEvaluated} de {data.rooms}</td></tr>
              <tr><td>Tempo médio da necessidade à conclusão</td><td>{data.indicators.daysToConclude === null ? 'Sem processos concluídos' : `${formatNumber(Math.round(data.indicators.daysToConclude * 10) / 10)} dias (${data.indicators.concluded} concluído(s))`}</td></tr>
              <tr><td>Tempo médio para resolver pendência</td><td>{data.indicators.daysToResolve === null ? 'Sem pendências resolvidas' : `${formatNumber(Math.round(data.indicators.daysToResolve * 10) / 10)} dias`}</td></tr>
            </tbody>
          </table>
        </div>
      </div>
    </Page>
  );
}
