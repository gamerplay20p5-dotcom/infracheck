import PDFDocument from 'pdfkit';
import { DOMAINS, FAMILIES, METHODS } from '../../shared/catalog.js';
import { describeRequirement, formatDate, formatMoney, formatValue } from '../../shared/format.js';
import { CRITICALITY, DISCLAIMER, FINDING_STATUS, OPINIONS, PENDING_KINDS, PENDING_STATUS, STAGES, type Opinion, type PendingKind, type Stage } from '../../shared/labels.js';
import type { StoredEvaluation } from '../evaluation.js';

export interface ReportData {
  type: 'tecnico' | 'administrativo';
  orgName: string;
  generatedBy: string;
  stage: Stage;
  unitPrice: number | null;
  evaluation: StoredEvaluation;
  stale: boolean;
  opinions: { decision: Opinion; justification: string; userName: string; registration: string; createdAt: Date; seq: number }[];
  events: { toStage: Stage; isException: boolean; justification: string | null; userName: string; createdAt: Date; blockers: string[] }[];
  pending: { title: string; kind: PendingKind; status: keyof typeof PENDING_STATUS; critical: boolean; ownerName: string | null; dueDate: string | null; estimatedCost: number | null }[];
}

const INK = '#0F2A36';
const MUTED = '#55676F';
const RED = '#A32019';

/** As fontes padrão do PDF usam WinAnsi: troca o que ficaria ilegível. */
const safe = (s: string) => s.replace(/≥/g, '>=').replace(/≤/g, '<=').replace(/μ/g, 'µ').replace(/[^\x09\x0a\x0d\x20-\x7e\xa0-\xff–—‘’“”•…]/g, '?');

export function renderReport(data: ReportData): Promise<Buffer> {
  const doc = new PDFDocument({ size: 'A4', margin: 48, bufferPages: true });
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
  const width = doc.page.width - 96;
  const line = (text: string, opts: { size?: number; bold?: boolean; color?: string; indent?: number; gap?: number } = {}) => {
    const indent = opts.indent ?? 0;
    doc.font(opts.bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(opts.size ?? 9.5).fillColor(opts.color ?? INK)
      .text(safe(text), 48 + indent, doc.y, { width: width - indent });
    if (opts.gap) doc.y += opts.gap;
  };
  const section = (title: string) => {
    if (doc.y > doc.page.height - 140) doc.addPage();
    doc.y += 12;
    line(title, { size: 13, bold: true, gap: 4 });
    doc.moveTo(48, doc.y).lineTo(48 + width, doc.y).lineWidth(0.7).strokeColor('#B9C7CD').stroke();
    doc.y += 8;
  };

  const { evaluation: e } = data;
  const { context, result } = e;
  line(data.type === 'tecnico' ? 'Relatório técnico preliminar de infraestrutura' : 'Relatório administrativo de planejamento', { size: 17, bold: true, gap: 4 });
  line(data.orgName, { size: 11, gap: 8 });
  line(`Processo: ${context.requestTitle} — etapa atual: ${STAGES[data.stage]}`);
  line(`Equipamento: ${context.quantity} x ${context.equipment.manufacturer} ${context.equipment.model}${context.equipment.variant ? `, variante ${context.equipment.variant}` : ''} (${FAMILIES[context.equipment.family]})`);
  line(`Local de destino: ${context.roomPath}`);
  line(`Avaliação nº ${e.seq}, de ${formatDate(e.createdAt.toISOString())}, por ${e.createdByName}. Motor de regras ${e.engineVersion}.`);
  line(`Emitido em ${formatDate(new Date().toISOString())} por ${data.generatedBy}.`, { gap: 8 });
  if (data.stale) line('ATENÇÃO: os dados mudaram depois desta avaliação. Reavalie antes de usar este relatório.', { bold: true, color: RED, gap: 6 });
  line(DISCLAIMER, { size: 8.5, color: MUTED });

  section('Resumo');
  line(result.summary.headline, { bold: true, gap: 3 });
  line(Object.entries(result.summary.counts).map(([k, v]) => `${FINDING_STATUS[k as keyof typeof FINDING_STATUS]}: ${v}`).join('   |   '), { size: 8.5, color: MUTED });

  const exceptions = data.events.filter((ev) => ev.isException);
  if (exceptions.length) {
    section('Avanços com exceção registrada');
    for (const ev of exceptions) {
      line(`${formatDate(ev.createdAt.toISOString())} — ${STAGES[ev.toStage]}, por ${ev.userName}`, { bold: true, color: RED });
      line(`Bloqueios ignorados: ${ev.blockers.join(' ')}`);
      line(`Justificativa: ${ev.justification}`, { gap: 6 });
    }
  }

  section('Pareceres de profissionais');
  if (!data.opinions.length) line('Nenhum parecer registrado.', { color: MUTED });
  for (const o of data.opinions) {
    line(`${OPINIONS[o.decision]} — ${o.userName}, registro ${o.registration}, ${formatDate(o.createdAt.toISOString())} (avaliação nº ${o.seq})`, { bold: true });
    line(o.justification, { gap: 6 });
  }

  const findings = data.type === 'tecnico' ? result.findings : result.findings.filter((f) => !['consistente', 'nao_aplicavel'].includes(f.status));
  section(data.type === 'tecnico' ? 'Itens avaliados' : 'Itens que exigem providência');
  if (!findings.length) line('Nenhum item com pendência nas evidências revisadas.');
  for (const f of findings) {
    if (doc.y > doc.page.height - 150) doc.addPage();
    const open = !['consistente', 'nao_aplicavel'].includes(f.status);
    line(`${f.label} (${DOMAINS[f.domain]})`, { bold: true, size: 10.5 });
    line(`${FINDING_STATUS[f.status]} — criticidade ${CRITICALITY[f.criticality].toLowerCase()}${f.blocking ? ' — impede a conclusão' : ''}`, { color: open ? RED : MUTED });
    line(f.explanation, { indent: 10 });
    for (const alert of f.alerts) line(alert, { indent: 10, color: RED });
    if (data.type === 'tecnico') {
      for (const r of f.requirements) {
        line(`Exigido${r.status === 'candidate' ? ' (candidato, não revisado)' : ''}: ${describeRequirement(r)}${r.condition ? ` — condição: ${r.condition}` : ''}`, { indent: 10 });
        if (r.source.documentTitle) {
          line(`Fonte: ${r.source.documentTitle}${r.source.versionLabel ? `, versão ${r.source.versionLabel}` : ''}${r.source.page ? `, p. ${r.source.page}` : ''}${r.source.quote ? ` — "${r.source.quote}"` : ''}`, { indent: 18, size: 8.5, color: MUTED });
        }
        if (r.approval) {
          line(`Requisito versão ${r.version}, aprovado por ${r.approval.name}, registro ${r.approval.registration}, em ${formatDate(r.approval.at)}.`, { indent: 18, size: 8.5, color: MUTED });
        }
      }
      for (const o of f.observations) {
        line(`Encontrado: ${formatValue(o.value, o.unit)} — ${METHODS[o.method]}, ${formatDate(o.observedAt)}${o.verified ? `, verificado por ${o.source.verifiedBy}` : ', não verificado'}${o.validUntil ? `, válido até ${formatDate(o.validUntil)}` : ''}${o.source.evidenceTitle ? `. Evidência: ${o.source.evidenceTitle}` : ''}`, { indent: 10 });
      }
    }
    if (f.action) line(`A avaliar: ${f.action}`, { indent: 10 });
    doc.y += 7;
  }

  section('Pendências e custos');
  for (const p of data.pending) {
    line(`${p.critical ? '[impeditiva] ' : ''}${p.title}`, { bold: true });
    line(`${PENDING_KINDS[p.kind]} | ${PENDING_STATUS[p.status]} | Responsável: ${p.ownerName ?? 'não definido'} | Prazo: ${formatDate(p.dueDate)} | Custo estimado: ${p.estimatedCost === null ? 'não informado' : formatMoney(p.estimatedCost)}`, { indent: 10, size: 8.5, gap: 3 });
  }
  if (!data.pending.length) line('Nenhuma pendência registrada.', { color: MUTED });
  const counted = data.pending.filter((p) => p.status !== 'dispensada');
  const known = counted.filter((p) => p.estimatedCost !== null);
  const missing = counted.length - known.length;
  const adequacy = known.reduce((sum, p) => sum + p.estimatedCost!, 0);
  doc.y += 6;
  line(`Equipamento: ${data.unitPrice === null ? 'preço não informado' : formatMoney(data.unitPrice * context.quantity)}`, { bold: true });
  line(`Adequações estimadas: ${known.length ? formatMoney(adequacy) : 'sem estimativa'}${missing ? ` (total parcial: ${missing} item(ns) sem custo)` : ''}`, { bold: true });

  if (data.type === 'administrativo') {
    section('Histórico do processo');
    for (const ev of data.events) line(`${formatDate(ev.createdAt.toISOString())} — ${STAGES[ev.toStage]} — ${ev.userName}${ev.justification ? `: ${ev.justification}` : ''}`);
  }

  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    // Sem margem inferior para o rodapé não abrir página nova.
    doc.page.margins.bottom = 0;
    doc.font('Helvetica').fontSize(8).fillColor(MUTED)
      .text(safe(`InfraCheck — apoio à decisão, não é laudo. Página ${i + 1} de ${range.count}`), 48, doc.page.height - 34, { width, align: 'right', lineBreak: false });
  }
  doc.end();
  return done;
}
