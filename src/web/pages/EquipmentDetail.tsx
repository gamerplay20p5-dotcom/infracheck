import { useEffect, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { api, useLoad } from '../api';
import { Back, Dialog, Empty, ErrorNote, Field, Form, Loading, orNull, Page, str, Tag, useAction, useSession } from '../ui';
import { DocumentFlags, UploadForm, type Doc } from './Documents';
import type { Model } from './Equipment';
import { AttributeSelect } from './RoomDetail';
import { attribute, DOMAINS, FAMILIES, OPERATORS, type Domain, type Operator } from '../../shared/catalog';
import { describeRequirement, formatDate, optionLabel } from '../../shared/format';
import { CRITICALITY, DOCUMENT_KINDS, type Criticality } from '../../shared/labels';
import { parseNumber, unitsOf } from '../../shared/units';

interface Requirement {
  id: string; attributeKey: string; operator: Operator; value: unknown; valueMax: number | null; unit: string | null; tolerancePct: number | null;
  condition: string | null; conditionResolved: boolean; variant: string | null; criticality: Criticality; documentId: string | null;
  documentTitle: string | null; versionLabel: string | null; page: number | null; quote: string | null; justification: string | null;
  origin: 'manual' | 'ia' | 'padrao'; verification: string; status: 'candidate' | 'approved' | 'rejected' | 'superseded'; version: number;
  createdByName: string; reviewedByName: string | null; reviewerRegistration: string | null; reviewedAt: string | null; reviewNote: string | null;
}
interface Job {
  id: string; documentTitle: string; provider: 'ia' | 'padrao'; status: 'running' | 'done' | 'failed'; candidates: number; flagged: number; messages: string[]; createdAt: string;
}
interface Data { model: Model; checklist: string[]; requirements: Requirement[]; documents: Doc[]; jobs: Job[] }

const ORIGIN = { manual: 'Registro manual', ia: 'Extraído por IA', padrao: 'Extraído por padrão local' };
const VERIFICATION: Record<string, string> = {
  conferida: 'Trecho localizado na página e coerente com o valor',
  trecho_nao_encontrado: 'O trecho citado não foi localizado na página indicada',
  valor_nao_confere: 'O valor ou a unidade não aparecem no trecho citado',
  sem_texto: 'Página sem texto: confira visualmente no original',
  manual_sem_trecho: 'Sem trecho para conferência automática',
  lido_ocr: 'Lido por OCR: confira no original',
};

function RequirementForm({ data, initialKey, current, onDone }: { data: Data; initialKey: string; current?: Requirement; onDone: () => void }) {
  const [key, setKey] = useState(initialKey);
  const attr = attribute(key)!;
  const operators: Operator[] = attr.type === 'number' ? ['gte', 'lte', 'eq', 'range'] : attr.type === 'enum' ? ['in'] : ['exige'];
  const [operator, setOperator] = useState<Operator>(current?.operator && current.operator !== 'nao_aplicavel' ? current.operator : attr.defaultOperator);
  const op = operators.includes(operator) ? operator : operators[0]!;
  const number = (d: FormData, name: string) => {
    if (!str(d, name)) return null;
    const n = parseNumber(str(d, name));
    if (n === null) throw new Error('Use números como 1200 ou 2,5.');
    return n;
  };
  return (
    <Form submit={current ? 'Salvar nova versão' : 'Registrar para revisão'} onSubmit={async (d) => {
      await api('POST', current ? `/requirements/${current.id}/revise` : `/models/${data.model.id}/requirements`, {
        attributeKey: key, operator: op,
        value: attr.type === 'boolean' ? true : attr.type === 'enum' ? d.getAll('option') : number(d, 'value'),
        valueMax: op === 'range' ? number(d, 'valueMax') : null,
        unit: orNull(d, 'unit'), tolerancePct: op === 'eq' ? number(d, 'tolerance') : null,
        condition: orNull(d, 'condition'), variant: orNull(d, 'variant'), documentId: orNull(d, 'documentId'),
        page: str(d, 'page') ? Number(str(d, 'page')) : null, quote: orNull(d, 'quote'),
      });
      onDone();
    }}>
      <Field label="Item">{current ? <input readOnly value={attr.label} /> : <AttributeSelect value={key} onChange={setKey} />}</Field>
      <div className="grid2" key={key}>
        {operators.length > 1 && (
          <Field label="A sala deve ter">
            <select value={op} onChange={(e) => setOperator(e.target.value as Operator)}>{operators.map((o) => <option key={o} value={o}>{OPERATORS[o]}</option>)}</select>
          </Field>
        )}
        {attr.type === 'number' && (
          <>
            <Field label={op === 'range' ? 'De' : 'Valor'}><input name="value" inputMode="decimal" required defaultValue={typeof current?.value === 'number' ? String(current.value).replace('.', ',') : ''} /></Field>
            {op === 'range' && <Field label="Até"><input name="valueMax" inputMode="decimal" required defaultValue={current?.valueMax != null ? String(current.valueMax).replace('.', ',') : ''} /></Field>}
            <Field label="Unidade"><select name="unit" defaultValue={current?.unit ?? attr.defaultUnit}>{unitsOf(attr.unitFamily!).map((u) => <option key={u}>{u}</option>)}</select></Field>
            {op === 'eq' && <Field label="Tolerância (%)" hint="Só se a fonte informar."><input name="tolerance" inputMode="decimal" defaultValue={current?.tolerancePct ?? ''} /></Field>}
          </>
        )}
      </div>
      {attr.type === 'enum' && (
        <fieldset>
          <legend>Opções aceitas</legend>
          {attr.options!.map((o) => <label key={o} className="check"><input type="checkbox" name="option" value={o} defaultChecked={Array.isArray(current?.value) && current.value.includes(o)} />{optionLabel(o)}</label>)}
        </fieldset>
      )}
      <Field label="Documento de origem">
        <select name="documentId" required defaultValue={current?.documentId ?? data.documents[0]?.id ?? ''}>
          {!data.documents.length && <option value="">Envie o documento antes</option>}
          {data.documents.map((doc) => <option key={doc.id} value={doc.id}>{doc.title}</option>)}
        </select>
      </Field>
      <div className="grid2">
        <Field label="Página"><input name="page" type="number" min={1} required defaultValue={current?.page ?? ''} /></Field>
        <Field label="Variante a que se refere" hint="Deixe em branco se vale para todas."><input name="variant" defaultValue={current?.variant ?? ''} /></Field>
      </div>
      <Field label="Trecho do documento" hint="Copie a frase exata para a conferência automática."><textarea name="quote" defaultValue={current?.quote ?? ''} /></Field>
      <Field label="Condição" hint="Ex.: somente com gerador de vapor integrado."><input name="condition" defaultValue={current?.condition ?? ''} /></Field>
    </Form>
  );
}

function PageText({ documentId, page, quote }: { documentId: string; page: number; quote: string | null }) {
  const { data } = useLoad<{ content: string }>(`/documents/${documentId}/pages/${page}`);
  if (!data) return null;
  const text = data.content;
  const at = quote ? text.indexOf(quote) : -1;
  if (!text.trim()) return <p className="note warn">Esta página não tem texto extraído. Abra o original.</p>;
  return <div className="pagetext" tabIndex={0} aria-label="Texto extraído da página">{at < 0 ? text : <>{text.slice(0, at)}<mark>{quote}</mark>{text.slice(at + quote!.length)}</>}</div>;
}

function ReviewForm({ req, onDone }: { req: Requirement; onDone: () => void }) {
  const [decision, setDecision] = useState<'approve' | 'reject'>('approve');
  const needsCheck = req.verification !== 'conferida' && req.operator !== 'nao_aplicavel';
  return (
    <Form submit={decision === 'approve' ? 'Aprovar requisito' : 'Rejeitar requisito'} onSubmit={async (d) => {
      await api('POST', `/requirements/${req.id}/review`, {
        decision, criticality: str(d, 'criticality') || 'a_definir', conditionResolved: d.get('conditionResolved') === 'on',
        checkedOriginal: d.get('checkedOriginal') === 'on', note: orNull(d, 'note'),
      });
      onDone();
    }}>
      <div>
        <strong>{attribute(req.attributeKey)?.label}</strong>
        <div className="value">{describeRequirement(req)}</div>
      </div>
      {req.operator === 'nao_aplicavel' ? <p>{req.justification}</p> : (
        <>
          <div className={`note ${needsCheck ? 'warn' : ''}`}>{VERIFICATION[req.verification]}</div>
          {req.documentId && (
            <>
              <a href={`/api/documents/${req.documentId}/file#page=${req.page}`} target="_blank" rel="noreferrer">Abrir {req.documentTitle}, página {req.page}</a>
              {req.page && <PageText documentId={req.documentId} page={req.page} quote={req.quote} />}
            </>
          )}
        </>
      )}
      <Field label="Decisão">
        <select value={decision} onChange={(e) => setDecision(e.target.value as 'approve' | 'reject')}>
          {req.status === 'candidate' && <option value="approve">Aprovar</option>}
          <option value="reject">Rejeitar</option>
        </select>
      </Field>
      {decision === 'approve' && (
        <>
          <Field label="Criticidade" hint="Crítica ou a definir impedem a conclusão enquanto não resolvidas.">
            <select name="criticality" defaultValue="a_definir">{Object.entries(CRITICALITY).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
          </Field>
          {req.condition && <label className="check"><input type="checkbox" name="conditionResolved" />A condição "{req.condition}" se aplica a esta compra.</label>}
          {needsCheck && <label className="check"><input type="checkbox" name="checkedOriginal" />Conferi o valor na página original.</label>}
        </>
      )}
      <Field label="Nota da revisão"><textarea name="note" /></Field>
    </Form>
  );
}

export function EquipmentDetail() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const { can, me } = useSession();
  const { data, error, reload } = useLoad<Data>(`/models/${id}`);
  const [dialog, setDialog] = useState<
    | { type: 'upload' } | { type: 'add'; key: string; current?: Requirement } | { type: 'review'; req: Requirement } | { type: 'waive'; key: string } | null
  >(null);
  const action = useAction();
  const running = data?.jobs.some((j) => j.status === 'running');
  const reading = data?.documents.some((d) => d.ocrStatus === 'running');
  useEffect(() => {
    if (!running && !reading) return;
    const timer = setInterval(() => void reload(), 3000);
    return () => clearInterval(timer);
  }, [running, reading, reload]);
  const item = params.get('item');
  const loaded = Boolean(data);
  useEffect(() => {
    if (loaded && item) document.getElementById(`item-${item}`)?.scrollIntoView({ block: 'center' });
  }, [loaded, item]);

  if (!data) return <Loading error={error} />;
  const { model } = data;
  const live = data.requirements.filter((r) => r.status === 'candidate' || r.status === 'approved');
  const history = data.requirements.filter((r) => r.status === 'rejected' || r.status === 'superseded');
  const keys = [...new Set([...data.checklist, ...live.map((r) => r.attributeKey)])];
  const reviewed = keys.filter((k) => live.some((r) => r.attributeKey === k && r.status === 'approved')).length;
  const close = () => { setDialog(null); void reload(); };
  const extract = (documentId: string, provider: 'ia' | 'padrao') =>
    action.run(async () => { await api('POST', `/models/${model.id}/extract`, { documentId, provider }); await reload(); });
  const provider = me.ai.providers.find((p) => p.id === me.org.ai_provider);
  const aiReason = !me.ai.providers.length ? 'IA não configurada no servidor' : !provider ? 'Nenhum provedor autorizado em Configurações' : null;
  const ocr = (documentId: string) => action.run(async () => { await api('POST', `/documents/${documentId}/ocr`); await reload(); });

  return (
    <Page
      title={`${model.manufacturer} ${model.model}`}
      crumbs={<Back to="/equipamentos">Equipamentos</Back>}
      actions={can('requirement.write') && data.documents.length > 0 && <button className="primary" onClick={() => setDialog({ type: 'add', key: keys[0]! })}>Adicionar requisito</button>}
    >
      <div className="stack lg">
        <p className="muted">{FAMILIES[model.family]}{model.variant ? `, variante ${model.variant}` : ''}. {reviewed} de {keys.length} itens com requisito revisado.</p>
        {can('requirement.review') && !me.user.registration && <div className="note warn">Preencha seu registro profissional em Configurações para aprovar requisitos.</div>}

        <div className="sheet stack">
          <div className="row between">
            <h2>Documentos do equipamento</h2>
            {can('document.upload') && <button onClick={() => setDialog({ type: 'upload' })}>Enviar documento</button>}
          </div>
          {!data.documents.length && <p className="muted">Envie o manual de pré-instalação desta variante para levantar os requisitos.</p>}
          {data.documents.map((doc) => (
            <div key={doc.id} className="row between">
              <div>
                <a href={`/api/documents/${doc.id}/file`} target="_blank" rel="noreferrer"><strong>{doc.title}</strong></a>
                <div className="small muted">{DOCUMENT_KINDS[doc.kind]}{doc.versionLabel && `, versão ${doc.versionLabel}`}, {doc.pageCount} pág.</div>
                <DocumentFlags doc={doc} />
                {doc.ocrStatus && <div className="small muted">{doc.ocrStatus === 'running' ? 'Lendo com OCR…' : doc.ocrStatus === 'done' ? 'Lido por OCR. Confira os números no original.' : doc.ocrMessage}</div>}
              </div>
              {can('requirement.write') && (
                <div className="row">
                  {me.ocr.enabled && doc.textStatus !== 'ok' && doc.ocrStatus !== 'done' && (
                    <button disabled={action.busy || doc.ocrStatus === 'running'} onClick={() => ocr(doc.id)}>Ler com OCR</button>
                  )}
                  <button disabled={action.busy || (doc.textStatus !== 'ok' && doc.textStatus !== 'partial' && doc.ocrStatus !== 'done')} onClick={() => extract(doc.id, 'padrao')}>Extrair localmente</button>
                  <button disabled={action.busy || running || Boolean(aiReason)} title={aiReason ?? `${provider!.label}, modelo ${provider!.model}, em ${provider!.host}`} onClick={() => extract(doc.id, 'ia')}>Extrair com IA</button>
                </div>
              )}
            </div>
          ))}
          {aiReason && data.documents.length > 0 && <p className="small muted">Extração com IA indisponível. {aiReason}.</p>}
          <ErrorNote error={action.error} />
          {data.jobs.slice(0, 3).map((j) => (
            <div key={j.id} className={`note ${j.status === 'failed' ? 'bad' : ''}`} role="status">
              {j.status === 'running' ? `Lendo "${j.documentTitle}" com IA. Pode levar alguns minutos.`
                : j.status === 'failed' ? `Extração de "${j.documentTitle}" falhou.`
                  : `"${j.documentTitle}": ${j.candidates} candidato(s), ${j.flagged} sem confirmação automática.`}
              {j.messages.length > 0 && <ul className="small">{j.messages.map((m, i) => <li key={i}>{m}</li>)}</ul>}
            </div>
          ))}
        </div>

        <div>
          <h2>Requisitos de instalação</h2>
          <p className="muted">Só requisitos aprovados por profissional habilitado entram no confronto.</p>
          {(Object.keys(DOMAINS) as Domain[]).map((domain) => {
            const inDomain = keys.filter((k) => attribute(k)?.domain === domain);
            if (!inDomain.length) return null;
            return (
              <section key={domain} className="domain">
                <h3>{DOMAINS[domain]}</h3>
                {inDomain.map((k) => {
                  const rows = live.filter((r) => r.attributeKey === k);
                  return (
                    <div key={k} id={`item-${k}`} className="finding" data-item={k} style={item === k ? { background: 'var(--blue-soft)' } : undefined}>
                      <div className="row between">
                        <strong>{attribute(k)!.label}</strong>
                        {can('requirement.write') && (
                          <div className="row">
                            {data.documents.length > 0 && <button className="link" onClick={() => setDialog({ type: 'add', key: k })}>Informar</button>}
                            {!rows.length && <button className="link" onClick={() => setDialog({ type: 'waive', key: k })}>Não se aplica</button>}
                          </div>
                        )}
                      </div>
                      {!rows.length && <Tag tone="desconhecido">Não levantado</Tag>}
                      {rows.map((r) => (
                        <div key={r.id} className="row between" style={{ borderTop: '1px solid var(--rule)', paddingTop: 8, marginTop: 8 }}>
                          <div className="grow">
                            <span className="value">{describeRequirement(r)}</span>{' '}
                            {r.status === 'approved' ? <Tag tone="consistente">Revisado</Tag> : <Tag tone="desconhecido">Aguarda revisão</Tag>}{' '}
                            {r.status === 'candidate' && r.verification !== 'conferida' && r.operator !== 'nao_aplicavel' && <Tag tone="conflitante">{VERIFICATION[r.verification]}</Tag>}
                            <div className="small muted">
                              {r.operator === 'nao_aplicavel' ? r.justification : `${r.documentTitle}, p. ${r.page}. ${ORIGIN[r.origin]}, versão ${r.version}.`}
                              {r.status === 'approved' && ` Aprovado por ${r.reviewedByName} (${r.reviewerRegistration}) em ${formatDate(r.reviewedAt)}. Criticidade ${CRITICALITY[r.criticality].toLowerCase()}.`}
                            </div>
                            {r.quote && <blockquote>{r.quote}</blockquote>}
                          </div>
                          <div className="row">
                            {can('requirement.write') && r.operator !== 'nao_aplicavel' && <button onClick={() => setDialog({ type: 'add', key: k, current: r })}>Corrigir</button>}
                            {can('requirement.review') && me.user.registration && (
                              <button className={r.status === 'candidate' ? 'primary' : ''} onClick={() => setDialog({ type: 'review', req: r })}>{r.status === 'candidate' ? 'Revisar' : 'Revogar'}</button>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  );
                })}
              </section>
            );
          })}
          {!keys.length && <Empty title="Nenhum item" />}
        </div>

        {history.length > 0 && (
          <details>
            <summary>Histórico de versões e rejeições ({history.length})</summary>
            <ul>
              {history.map((r) => (
                <li key={r.id} className="small">
                  {attribute(r.attributeKey)?.label}: {describeRequirement(r)}, versão {r.version}, {r.status === 'rejected' ? 'rejeitado' : 'substituído'}
                  {r.reviewedByName && ` por ${r.reviewedByName}`}{r.reviewNote && ` — ${r.reviewNote}`}
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>

      {dialog?.type === 'upload' && <Dialog title="Enviar documento" onClose={() => setDialog(null)}><UploadForm modelId={model.id} onDone={close} /></Dialog>}
      {dialog?.type === 'add' && (
        <Dialog title={dialog.current ? 'Corrigir requisito' : 'Adicionar requisito'} onClose={() => setDialog(null)}>
          <RequirementForm data={data} initialKey={dialog.key} current={dialog.current} onDone={close} />
        </Dialog>
      )}
      {dialog?.type === 'review' && <Dialog title="Revisar requisito" onClose={() => setDialog(null)}><ReviewForm req={dialog.req} onDone={close} /></Dialog>}
      {dialog?.type === 'waive' && (
        <Dialog title="Item não se aplica" onClose={() => setDialog(null)}>
          <Form submit="Registrar para revisão" onSubmit={async (d) => {
            await api('POST', `/models/${model.id}/requirements`, { attributeKey: dialog.key, operator: 'nao_aplicavel', justification: str(d, 'justification') });
            close();
          }}>
            <p><strong>{attribute(dialog.key)!.label}</strong></p>
            <Field label="Por que não se aplica a este equipamento" hint="Vale somente depois de aprovado por profissional habilitado."><textarea name="justification" required /></Field>
          </Form>
        </Dialog>
      )}
    </Page>
  );
}
