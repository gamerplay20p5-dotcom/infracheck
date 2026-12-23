import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, useLoad } from '../api';
import { Back, Dialog, Empty, ErrorNote, Field, Form, Loading, orNull, Page, StatusTag, str, Tag, useAction, useSession } from '../ui';
import { RequestForm, type RequestRow } from './Requests';
import type { EvaluationResult, Finding, RequirementInput } from '../../engine/evaluate';
import { attribute, DOMAINS, METHODS, type Domain } from '../../shared/catalog';
import { describeRequirement, formatDate, formatMoney, formatNumber, formatValue } from '../../shared/format';
import {
  CRITICALITY, DISCLAIMER, FINDING_STATUS, OPINIONS, PENDING_KINDS, PENDING_STATUS, STAGE_FLOW, STAGES,
  type FindingStatus, type Opinion, type PendingKind, type Stage,
} from '../../shared/labels';
import { toBase } from '../../shared/units';

interface Pending {
  id: string; attributeKey: string | null; kind: PendingKind; title: string; description: string; critical: boolean; ownerId: string | null;
  ownerName: string | null; dueDate: string | null; estimatedCost: number | null; status: keyof typeof PENDING_STATUS;
  resolutionNote: string | null; resolvedBy: string | null;
}
interface Data {
  request: RequestRow & { roomPath: string };
  evaluation: null | { id: string; seq: number; createdAt: string; createdByName: string; result: EvaluationResult };
  stale: boolean;
  pending: Pending[];
  costHistory: Record<string, { median: number; count: number }>;
  opinions: { decision: Opinion; justification: string; userName: string; registration: string; createdAt: string; seq: number }[];
  events: { fromStage: Stage | null; toStage: Stage; isException: boolean; justification: string | null; userName: string; createdAt: string; blockers: string[] }[];
  blockers: string[];
}

/** Cota: mostra onde o valor medido cai em relação ao limite exigido. */
function Gauge({ finding }: { finding: Finding }) {
  const attr = attribute(finding.attributeKey);
  const req = finding.requirements.find((r) => r.status === 'approved' && r.operator !== 'nao_aplicavel');
  if (!attr?.unitFamily || !req || typeof req.value !== 'number' || !req.unit) return null;
  const family = attr.unitFamily;
  const unit = req.unit;
  const low = toBase(req.value, family, unit);
  if (!low) return null;
  const high = req.operator === 'range' && req.valueMax !== null ? toBase(req.valueMax, family, unit)?.value : undefined;
  const observed = finding.observations.flatMap((o) => {
    if (typeof o.value !== 'number' || !o.unit) return [];
    const b = toBase(o.value, family, o.unit);
    return b && b.ref === low.ref ? [{ base: b.value, obs: o }] : [];
  });
  if (!observed.length) return null;
  const all = [low.value, high ?? low.value, ...observed.map((o) => o.base)];
  const span = Math.max(...all) - Math.min(...all) || Math.abs(low.value) || 1;
  const min = Math.min(...all) - span * 0.35;
  const max = Math.max(...all) + span * 0.35;
  const at = (v: number) => ((v - min) / (max - min)) * 100;
  const zone = req.operator === 'gte' ? { left: at(low.value), width: 100 - at(low.value), cls: '' }
    : req.operator === 'lte' ? { left: 0, width: at(low.value), cls: 'upper' }
      : req.operator === 'range' && high !== undefined ? { left: at(low.value), width: at(high) - at(low.value), cls: 'closed' }
        : { left: at(low.value), width: 0, cls: 'point' };
  return (
    <div className="cota" role="img" aria-label={`Exigido: ${describeRequirement(req)}. Encontrado: ${observed.map((o) => formatValue(o.obs.value, o.obs.unit)).join(', ')}.`}>
      <div className="axis" />
      <span className="lbl need" style={{ left: `${zone.left + (req.operator === 'lte' ? zone.width : 0)}%` }}>exige {formatValue(req.value, req.unit)}</span>
      <div className={`zone ${zone.cls}`} style={{ left: `${zone.left}%`, width: `${zone.width}%` }} />
      {observed.map(({ base, obs }) => {
        const passes = finding.status !== 'divergente';
        return (
          <span key={obs.id}>
            <span className={`mark ${!obs.verified || obs.method === 'foto' ? 'weak' : passes ? '' : 'fail'}`} style={{ left: `${at(base)}%` }} title={`Sala: ${formatValue(obs.value, obs.unit)}`} />
            <span className="lbl" style={{ left: `${at(base)}%` }}>sala {formatValue(obs.value, obs.unit)}</span>
          </span>
        );
      })}
    </div>
  );
}

function Source({ req }: { req: RequirementInput }) {
  const s = req.source;
  if (!s.documentTitle) return null;
  return (
    <>
      <div className="small muted">{s.documentTitle}{s.versionLabel && `, versão ${s.versionLabel}`}{s.page && `, página ${s.page}`}</div>
      {s.quote && <blockquote>{s.quote}</blockquote>}
    </>
  );
}

function FindingCard({ finding: f, request }: { finding: Finding; request: Data['request'] }) {
  const open = !['consistente', 'nao_aplicavel'].includes(f.status);
  return (
    <article className={`finding ${f.blocking ? 'blocking' : ''}`} data-item={f.attributeKey}>
      <div className="row between">
        <div>
          <strong>{f.label}</strong>
          <div className="small muted">Criticidade {CRITICALITY[f.criticality].toLowerCase()}{f.blocking && ' · impede a conclusão'}</div>
        </div>
        <StatusTag status={f.status} />
      </div>
      <p style={{ marginTop: 8 }}>{f.explanation}</p>
      {f.alerts.map((a) => <p key={a} className="error">{a}</p>)}
      {f.status !== 'nao_aplicavel' && (f.requirements.length > 0 || f.observations.length > 0) && (
        <div className="confront">
          <div>
            <h4>O equipamento exige</h4>
            {f.requirements.length ? f.requirements.map((r) => (
              <div key={r.id} style={{ marginBottom: 6 }}>
                <div className="value">{describeRequirement(r)}</div>
                {r.status === 'candidate' && <Tag tone="desconhecido">Candidato, não revisado</Tag>}
                {r.condition && <div className="small">Condição: {r.condition}</div>}
                <Source req={r} />
              </div>
            )) : <div className="muted">Não levantado</div>}
          </div>
          <div>
            <h4>A sala oferece</h4>
            {f.observations.length ? f.observations.map((o) => (
              <div key={o.id} style={{ marginBottom: 6 }}>
                <div className="value">{formatValue(o.value, o.unit)}</div>
                <div className="small muted">
                  {METHODS[o.method]}, {formatDate(o.observedAt)}. {o.verified ? `Verificado por ${o.source.verifiedBy}` : 'Não verificado'}
                  {o.validUntil && `. Válido até ${formatDate(o.validUntil)}`}
                  {o.source.evidenceTitle && `. Evidência: ${o.source.evidenceTitle}`}
                </div>
              </div>
            )) : <div className="muted">Sem registro na sala</div>}
          </div>
        </div>
      )}
      <Gauge finding={f} />
      {f.action && <p className="small" style={{ marginTop: 8 }}><strong>A avaliar:</strong> {f.action}</p>}
      {open && (
        <div className="row small" style={{ marginTop: 4 }}>
          <Link to={`/equipamentos/${request.modelId}?item=${f.attributeKey}`}>Ver requisito</Link>
          <Link to={`/ambientes/${request.roomId}?item=${f.attributeKey}`}>Registrar na sala</Link>
        </div>
      )}
    </article>
  );
}

function Confront({ data }: { data: Data }) {
  const [filter, setFilter] = useState<'all' | 'blocking' | FindingStatus>('all');
  const result = data.evaluation!.result;
  const shown = result.findings.filter((f) => filter === 'all' || (filter === 'blocking' ? f.blocking : f.status === filter));
  const statuses = (Object.keys(FINDING_STATUS) as FindingStatus[]).filter((s) => result.summary.counts[s]);
  const domains = [...new Set(shown.map((f) => f.domain))] as Domain[];
  return (
    <div className="stack">
      <h2>{result.summary.headline}</h2>
      <div className="coverage" role="img" aria-label={statuses.map((s) => `${FINDING_STATUS[s]}: ${result.summary.counts[s]}`).join(', ')}>
        {statuses.map((s) => <span key={s} className={`fill-${s}`} style={{ flex: result.summary.counts[s] }} />)}
      </div>
      <div className="chips" role="group" aria-label="Filtrar itens">
        <button aria-pressed={filter === 'all'} onClick={() => setFilter('all')}>Todos ({result.summary.total})</button>
        <button aria-pressed={filter === 'blocking'} onClick={() => setFilter('blocking')}>Impedem conclusão ({result.summary.blocking})</button>
        {statuses.map((s) => <button key={s} aria-pressed={filter === s} onClick={() => setFilter(s)}>{FINDING_STATUS[s]} ({result.summary.counts[s]})</button>)}
      </div>
      <div>
        {domains.map((d) => (
          <section key={d} className="domain">
            <h3>{DOMAINS[d]}</h3>
            {shown.filter((f) => f.domain === d).map((f) => <FindingCard key={f.attributeKey} finding={f} request={data.request} />)}
          </section>
        ))}
        {!shown.length && <p className="muted">Nenhum item neste filtro.</p>}
      </div>
    </div>
  );
}

function PendingForm({ item, history, onDone }: { item: Pending; history?: { median: number; count: number }; onDone: () => void }) {
  const users = useLoad<{ id: string; name: string; active: boolean }[]>('/users');
  if (!users.data) return <Loading error={users.error} />;
  return (
    <Form submit="Salvar pendência" onSubmit={async (d) => {
      await api('PATCH', `/pending/${item.id}`, {
        ownerId: orNull(d, 'ownerId'), dueDate: orNull(d, 'dueDate'), status: str(d, 'status'), resolutionNote: orNull(d, 'note'),
        estimatedCost: str(d, 'cost') ? Number(str(d, 'cost')) : null,
      });
      onDone();
    }}>
      <p>{item.description}</p>
      <div className="grid2">
        <Field label="Situação">
          <select name="status" defaultValue={item.status}>{Object.entries(PENDING_STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        </Field>
        <Field label="Responsável">
          <select name="ownerId" defaultValue={item.ownerId ?? ''}>
            <option value="">Não definido</option>
            {users.data.filter((u) => u.active).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
          </select>
        </Field>
        <Field label="Prazo"><input type="date" name="dueDate" defaultValue={item.dueDate ?? ''} /></Field>
        <Field label="Custo estimado (R$)" hint={history ? `Mediana de ${history.count} pendências resolvidas deste item: ${formatMoney(history.median)}` : 'Sem histórico suficiente para sugerir.'}>
          <input type="number" min={0} step="0.01" name="cost" defaultValue={item.estimatedCost ?? ''} />
        </Field>
      </div>
      <Field label="Como foi resolvida ou por que foi dispensada"><textarea name="note" defaultValue={item.resolutionNote ?? ''} /></Field>
    </Form>
  );
}

function PendingList({ data, reload }: { data: Data; reload: () => Promise<void> }) {
  const { can } = useSession();
  const [editing, setEditing] = useState<Pending | null>(null);
  if (!data.pending.length) return <Empty title="Nenhuma pendência">As pendências são criadas pela avaliação de infraestrutura.</Empty>;
  const counted = data.pending.filter((p) => p.status !== 'dispensada');
  const known = counted.filter((p) => p.estimatedCost !== null);
  return (
    <div className="stack">
      <p>
        <strong>Adequações estimadas: {known.length ? formatMoney(known.reduce((s, p) => s + p.estimatedCost!, 0)) : 'sem estimativa'}</strong>
        {counted.length > known.length && <span className="muted"> (total parcial: {formatNumber(counted.length - known.length)} sem custo informado)</span>}
      </p>
      <div className="table-wrap">
        <table className="cards">
          <thead><tr><th>Pendência</th><th>Responsável e prazo</th><th>Custo</th><th>Situação</th><th /></tr></thead>
          <tbody>
            {data.pending.map((p) => (
              <tr key={p.id}>
                <td><strong>{p.title}</strong><div className="small muted">{PENDING_KINDS[p.kind]}</div>{p.critical && <Tag tone="divergente">Impeditiva</Tag>}{p.resolutionNote && <div className="small">{p.resolutionNote}{p.resolvedBy && ` (${p.resolvedBy})`}</div>}</td>
                <td data-label="Responsável">{p.ownerName ?? 'Não definido'}<div className="small muted">{p.dueDate ? formatDate(p.dueDate) : 'sem prazo'}</div></td>
                <td data-label="Custo">{p.estimatedCost === null ? 'não informado' : formatMoney(p.estimatedCost)}</td>
                <td data-label="Situação">{PENDING_STATUS[p.status]}</td>
                <td>{can('pending.write') && <button onClick={() => setEditing(p)}>Atualizar</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {editing && (
        <Dialog title={editing.title} onClose={() => setEditing(null)}>
          <PendingForm item={editing} history={data.costHistory[editing.attributeKey ?? '']} onDone={() => { setEditing(null); void reload(); }} />
        </Dialog>
      )}
    </div>
  );
}

function Decision({ data, reload }: { data: Data; reload: () => Promise<void> }) {
  const { can, me } = useSession();
  const { request, evaluation } = data;
  const index = STAGE_FLOW.indexOf(request.stage);
  const next = index >= 0 ? STAGE_FLOW[index + 1] : undefined;
  const gated = next !== undefined && ['ordem_fornecimento', 'recebimento', 'instalacao', 'concluido'].includes(next);
  const blocked = gated && data.blockers.length > 0;
  const move = async (stage: Stage, justification: string | null, exception = false) => {
    await api('POST', `/requests/${request.id}/stage`, { stage, justification, exception });
    await reload();
  };
  const { busy, error, run } = useAction();

  return (
    <div className="stack lg">
      <div className="sheet stack">
        <h2>Parecer de profissional habilitado</h2>
        {data.opinions.map((o) => (
          <div key={o.createdAt}>
            <strong>{OPINIONS[o.decision]}</strong>
            <div className="small muted">{o.userName}, registro {o.registration}, {formatDate(o.createdAt)}, avaliação nº {o.seq}</div>
            <p>{o.justification}</p>
          </div>
        ))}
        {!data.opinions.length && <p className="muted">Nenhum parecer registrado.</p>}
        {can('opinion.write') && evaluation && (me.user.registration ? (
          <Form submit="Registrar parecer" onSubmit={async (d) => {
            await api('POST', `/requests/${request.id}/opinion`, { evaluationId: evaluation.id, decision: str(d, 'decision'), justification: str(d, 'justification') });
            await reload();
          }}>
            <Field label="Parecer">
              <select name="decision" defaultValue="requer_complemento">{Object.entries(OPINIONS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
            </Field>
            <Field label="Justificativa"><textarea name="justification" required minLength={15} /></Field>
          </Form>
        ) : <p className="note warn">Preencha seu registro profissional em <Link to="/configuracoes">Configurações</Link> para emitir parecer.</p>)}
      </div>

      <div className="sheet stack">
        <h2>Etapa do processo</h2>
        {blocked && (
          <div className="note bad">
            <strong>{STAGES[next]} está bloqueada.</strong>
            <ul>{data.blockers.map((b) => <li key={b}>{b}</li>)}</ul>
          </div>
        )}
        <ErrorNote error={error} />
        {can('request.advance') && next && !blocked && (
          <div><button className="primary" disabled={busy} onClick={() => run(() => move(next, null))}>Avançar para {STAGES[next].toLowerCase()}</button></div>
        )}
        {can('request.advance') && blocked && can('request.exception') && (
          <details>
            <summary>Avançar mesmo assim, registrando exceção</summary>
            <div style={{ marginTop: 10 }}>
              <Form submit={`Registrar exceção e avançar para ${STAGES[next].toLowerCase()}`} onSubmit={(d) => move(next, str(d, 'justification'), true)}>
                <p className="small">A exceção fica no histórico, nos relatórios e no painel, com seu nome e os bloqueios ignorados.</p>
                <Field label="Justificativa (mínimo 30 caracteres)"><textarea name="justification" required minLength={30} /></Field>
              </Form>
            </div>
          </details>
        )}
        {can('request.advance') && (
          <details>
            <summary>Voltar etapa, cancelar ou reabrir</summary>
            <div style={{ marginTop: 10 }}>
              <Form submit="Mudar etapa" onSubmit={(d) => move(str(d, 'stage') as Stage, str(d, 'justification'))}>
                <Field label="Nova etapa">
                  <select name="stage">
                    {request.stage === 'cancelado' ? <option value="necessidade">Reabrir na necessidade</option> : (
                      <>
                        {STAGE_FLOW.slice(0, Math.max(index, 0)).map((s) => <option key={s} value={s}>Voltar para {STAGES[s].toLowerCase()}</option>)}
                        {request.stage !== 'concluido' && <option value="cancelado">Cancelar processo</option>}
                      </>
                    )}
                  </select>
                </Field>
                <Field label="Motivo"><textarea name="justification" required /></Field>
              </Form>
            </div>
          </details>
        )}
      </div>

      <div className="sheet">
        <h2>Histórico</h2>
        <ul className="stack">
          {data.events.map((e) => (
            <li key={e.createdAt}>
              {formatDate(e.createdAt)}: <strong>{STAGES[e.toStage]}</strong>, por {e.userName}
              {e.isException && <> <Tag tone="divergente">Exceção</Tag><div className="small">Ignorado: {e.blockers.join(' ')}</div></>}
              {e.justification && <div className="small muted">{e.justification}</div>}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

const TABS = { confronto: 'Confronto', pendencias: 'Pendências', decisao: 'Parecer e etapa' } as const;

export function RequestDetail() {
  const { id } = useParams();
  const { can } = useSession();
  const { data, error, reload } = useLoad<Data>(`/requests/${id}`);
  const [tab, setTab] = useState<keyof typeof TABS>('confronto');
  const [editing, setEditing] = useState(false);
  const evaluateAction = useAction();
  if (!data) return <Loading error={error} />;
  const { request, evaluation } = data;
  const current = STAGE_FLOW.indexOf(request.stage);
  const evaluateButton = can('evaluation.run') && (
    <button className="primary" disabled={evaluateAction.busy} onClick={() => evaluateAction.run(async () => { await api('POST', `/requests/${id}/evaluate`); await reload(); })}>
      {evaluation ? 'Reavaliar' : 'Avaliar infraestrutura'}
    </button>
  );
  return (
    <Page
      title={request.title}
      crumbs={<Back to="/aquisicoes">Aquisições</Back>}
      actions={<>{can('request.write') && <button onClick={() => setEditing(true)}>Editar</button>}{evaluateButton}</>}
    >
      <div className="stack">
        <p className="muted">
          {request.quantity} x <Link to={`/equipamentos/${request.modelId}`}>{request.manufacturer} {request.model}{request.variant && ` (${request.variant})`}</Link>
          {' em '}<Link to={`/ambientes/${request.roomId}`}>{request.roomPath}</Link>. Responsável: {request.ownerName}.
        </p>
        {request.stage === 'cancelado' ? <Tag>Processo cancelado</Tag> : (
          <ol className="steps" aria-label="Etapas">
            {STAGE_FLOW.map((s, i) => <li key={s} className={i < current ? 'done' : i === current ? 'current' : ''} aria-current={i === current ? 'step' : undefined}>{STAGES[s]}</li>)}
          </ol>
        )}
        <ErrorNote error={evaluateAction.error} />
        {data.stale && <div className="note warn">Os dados mudaram depois da avaliação nº {evaluation!.seq}. Reavalie para atualizar o confronto.</div>}
        {evaluation && (
          <div className="row">
            <a className="btn" href={`/api/requests/${id}/report.pdf?type=tecnico`}>Relatório técnico (PDF)</a>
            <a className="btn" href={`/api/requests/${id}/report.pdf?type=administrativo`}>Relatório administrativo (PDF)</a>
            <a className="btn" href={`/api/requests/${id}/findings.csv`}>Itens (CSV)</a>
          </div>
        )}
        <div className="chips" role="group" aria-label="Seções">
          {Object.entries(TABS).map(([k, v]) => (
            <button key={k} aria-pressed={tab === k} onClick={() => setTab(k as keyof typeof TABS)}>
              {v}{k === 'pendencias' && ` (${data.pending.filter((p) => p.status === 'aberta' || p.status === 'em_andamento').length})`}
            </button>
          ))}
        </div>
        {tab === 'confronto' && (evaluation
          ? <><Confront data={data} /><p className="small muted">Avaliação nº {evaluation.seq}, {formatDate(evaluation.createdAt)}, por {evaluation.createdByName}. {DISCLAIMER}</p></>
          : <Empty title="Ainda não avaliado" action={evaluateButton}>A avaliação compara os requisitos revisados do equipamento com o que foi verificado na sala.</Empty>)}
        {tab === 'pendencias' && <PendingList data={data} reload={reload} />}
        {tab === 'decisao' && <Decision data={data} reload={reload} />}
      </div>
      {editing && <Dialog title="Editar processo" onClose={() => setEditing(false)}><RequestForm initial={request} onDone={() => { setEditing(false); void reload(); }} /></Dialog>}
    </Page>
  );
}
