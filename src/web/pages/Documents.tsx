import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, useLoad } from '../api';
import { Dialog, Empty, Field, Form, Loading, Page, Tag, useSession } from '../ui';
import { formatDate, formatNumber } from '../../shared/format';
import { DOCUMENT_KINDS, type DocumentKind } from '../../shared/labels';
import { roomOptions, type Location } from './Rooms';
import type { Model } from './Equipment';

export interface Doc {
  id: string; kind: DocumentKind; title: string; filename: string; mime: string; size: number; sha256: string; versionLabel: string | null;
  documentDate: string | null; modelName: string | null; locationName: string | null; pageCount: number;
  textStatus: 'ok' | 'partial' | 'none' | 'not_applicable' | 'failed'; ocrStatus: 'running' | 'done' | 'failed' | null; ocrMessage: string | null; injectionWarning: boolean; createdAt: string; uploadedBy: string;
}

const TEXT_STATUS = {
  ok: null,
  partial: 'Algumas páginas sem texto legível',
  none: 'Sem texto: digitalização, requer OCR',
  not_applicable: null,
  failed: 'Não foi possível ler o PDF',
} as const;

export function DocumentFlags({ doc }: { doc: Doc }) {
  const warning = TEXT_STATUS[doc.textStatus];
  return (
    <>
      {warning && <div><Tag tone="desconhecido">{warning}</Tag></div>}
      {doc.injectionWarning && <div><Tag tone="conflitante">Texto com aparência de instrução a IA</Tag></div>}
    </>
  );
}

export function UploadForm({ modelId, onDone }: { modelId?: string; onDone: () => void }) {
  const models = useLoad<Model[]>('/models');
  const locations = useLoad<Location[]>('/locations');
  return (
    <Form submit="Enviar documento" onSubmit={async (d) => {
      const file = d.get('file');
      if (!(file instanceof File) || !file.size) throw new Error('Selecione um arquivo.');
      if (modelId) d.set('modelId', modelId);
      await api('POST', '/documents', d);
      onDone();
    }}>
      <Field label="Arquivo" hint="PDF, imagem ou texto, até 20 MB. Não envie documentos com dados de pacientes."><input type="file" name="file" required accept=".pdf,.txt,image/png,image/jpeg,image/webp" /></Field>
      <Field label="Tipo"><select name="kind">{Object.entries(DOCUMENT_KINDS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
      <Field label="Título"><input name="title" required /></Field>
      <div className="grid2">
        <Field label="Versão ou revisão"><input name="versionLabel" /></Field>
        <Field label="Data do documento"><input type="date" name="documentDate" /></Field>
      </div>
      {!modelId && (
        <div className="grid2">
          <Field label="Equipamento relacionado">
            <select name="modelId" defaultValue=""><option value="">Nenhum</option>{models.data?.map((m) => <option key={m.id} value={m.id}>{m.manufacturer} {m.model}</option>)}</select>
          </Field>
          <Field label="Sala relacionada">
            <select name="locationId" defaultValue=""><option value="">Nenhuma</option>{roomOptions(locations.data ?? []).map((r) => <option key={r.id} value={r.id}>{r.path}</option>)}</select>
          </Field>
        </div>
      )}
      <p className="small muted">Confirme que a instituição tem autorização para usar este documento, especialmente manuais de fabricante e normas licenciadas.</p>
    </Form>
  );
}

export function Documents() {
  const { can } = useSession();
  const { data, error, reload } = useLoad<Doc[]>('/documents');
  const [uploading, setUploading] = useState(false);
  const add = can('document.upload') && <button className="primary" onClick={() => setUploading(true)}>Enviar documento</button>;
  return (
    <Page title="Documentos" actions={data?.length ? add : null}>
      {!data ? <Loading error={error} /> : !data.length ? (
        <Empty title="Nenhum documento" action={add}>Manuais, propostas, editais, plantas, laudos e fotos ficam aqui, com versão e impressão digital.</Empty>
      ) : (
        <div className="table-wrap">
          <table className="cards">
            <thead><tr><th>Documento</th><th>Vínculo</th><th>Versão</th><th>Enviado</th></tr></thead>
            <tbody>
              {data.map((d) => (
                <tr key={d.id}>
                  <td>
                    <a href={`/api/documents/${d.id}/file`} target="_blank" rel="noreferrer"><strong>{d.title}</strong></a>
                    <div className="small muted">{DOCUMENT_KINDS[d.kind]}, {formatNumber(Math.ceil(d.size / 1024))} KB{d.pageCount > 0 && `, ${d.pageCount} pág.`}</div>
                    <div className="small muted" title={d.sha256}>SHA-256 {d.sha256.slice(0, 16)}…</div>
                    <DocumentFlags doc={d} />
                  </td>
                  <td data-label="Vínculo">{d.modelName ?? d.locationName ?? '—'}</td>
                  <td data-label="Versão">{d.versionLabel ?? 'não informada'}{d.documentDate && <div className="small muted">{formatDate(d.documentDate)}</div>}</td>
                  <td data-label="Enviado">{formatDate(d.createdAt)}<div className="small muted">{d.uploadedBy}</div></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="small muted" style={{ marginTop: 12 }}>Ambientes e equipamentos podem ser vinculados no envio. <Link to="/referencias">Ver referências de pesquisa.</Link></p>
      {uploading && <Dialog title="Enviar documento" onClose={() => setUploading(false)}><UploadForm onDone={() => { setUploading(false); void reload(); }} /></Dialog>}
    </Page>
  );
}
