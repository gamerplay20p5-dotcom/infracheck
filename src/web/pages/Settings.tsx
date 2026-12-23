import { useState } from 'react';
import { api, useLoad } from '../api';
import { Field, Form, Loading, orNull, Page, str, useAction, ErrorNote, useSession } from '../ui';
import { ROLES, type Role } from '../../shared/labels';

interface User { id: string; name: string; email?: string; role: Role; registration?: string | null; active: boolean }
interface Audit { id: number; action: string; entity: string; details: Record<string, unknown>; at: string; userName: string | null }

function Users() {
  const users = useLoad<User[]>('/users');
  const [link, setLink] = useState<string | null>(null);
  const action = useAction();
  if (!users.data) return <Loading error={users.error} />;
  const change = (u: User, patch: Partial<User>) =>
    action.run(async () => { await api('PATCH', `/users/${u.id}`, { role: u.role, active: u.active, ...patch }); await users.reload(); });
  return (
    <div className="sheet stack">
      <h2>Pessoas e permissões</h2>
      <ErrorNote error={action.error} />
      <div className="table-wrap">
        <table className="cards">
          <thead><tr><th>Pessoa</th><th>Perfil</th><th>Acesso</th></tr></thead>
          <tbody>
            {users.data.map((u) => (
              <tr key={u.id}>
                <td><strong>{u.name}</strong><div className="small muted">{u.email}{u.registration && ` · ${u.registration}`}</div></td>
                <td data-label="Perfil">
                  <select aria-label={`Perfil de ${u.name}`} value={u.role} onChange={(e) => change(u, { role: e.target.value as Role })}>
                    {Object.entries(ROLES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                  </select>
                </td>
                <td data-label="Acesso"><button onClick={() => change(u, { active: !u.active })}>{u.active ? 'Desativar' : 'Reativar'}</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <h3>Convidar ou redefinir senha</h3>
      <Form submit="Gerar link" onSubmit={async (d) => {
        const res = await api<{ path: string }>('POST', '/invites', { email: str(d, 'email'), role: str(d, 'role'), purpose: str(d, 'purpose') });
        setLink(window.location.origin + res.path);
      }}>
        <div className="grid2">
          <Field label="E-mail"><input type="email" name="email" required /></Field>
          <Field label="Perfil"><select name="role" defaultValue="vistoriador">{Object.entries(ROLES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
          <Field label="Finalidade"><select name="purpose"><option value="invite">Convite</option><option value="reset">Redefinir senha</option></select></Field>
        </div>
      </Form>
      {link && (
        <div className="note">
          Envie este link à pessoa por um canal seguro. Vale por 3 dias e só uma vez.
          <input readOnly value={link} aria-label="Link gerado" onFocus={(e) => e.target.select()} />
        </div>
      )}
    </div>
  );
}

function AuditLog() {
  const { data, error } = useLoad<Audit[]>('/audit');
  if (!data) return <Loading error={error} />;
  return (
    <details className="sheet">
      <summary>Trilha de auditoria (últimos {data.length} eventos)</summary>
      <div className="table-wrap" style={{ marginTop: 12 }}>
        <table className="cards">
          <thead><tr><th>Quando</th><th>Quem</th><th>Ação</th></tr></thead>
          <tbody>
            {data.map((a) => (
              <tr key={a.id}>
                <td>{new Date(a.at).toLocaleString('pt-BR')}</td>
                <td data-label="Quem">{a.userName}</td>
                <td data-label="Ação">{a.action} ({a.entity})<div className="small muted">{Object.entries(a.details).map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : String(v)}`).join(', ').slice(0, 200)}</div></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

export function Settings() {
  const { me, refresh, can } = useSession();
  const [saved, setSaved] = useState('');
  return (
    <Page title="Configurações">
      <div className="stack lg">
        {saved && <div className="note" role="status">{saved}</div>}
        <div className="sheet">
          <h2>Meu perfil</h2>
          <Form submit="Salvar perfil" onSubmit={async (d) => {
            await api('PATCH', '/profile', { name: str(d, 'name'), registration: orNull(d, 'registration') });
            await refresh();
            setSaved('Perfil salvo.');
          }}>
            <Field label="Nome"><input name="name" required defaultValue={me.user.name} /></Field>
            <Field label="Registro profissional" hint="CREA, CFT, CAU ou outro. Obrigatório para revisar requisitos, verificar observações e emitir parecer. O sistema não valida o registro."><input name="registration" defaultValue={me.user.registration ?? ''} /></Field>
          </Form>
        </div>
        {can('org.manage') && (
          <div className="sheet">
            <h2>Instituição</h2>
            <Form submit="Salvar instituição" onSubmit={async (d) => {
              await api('PATCH', '/org', { name: str(d, 'name'), aiProvider: str(d, 'ai') || null });
              await refresh();
              setSaved('Instituição salva.');
            }} extra={<a className="btn" href="/api/export">Exportar dados (JSON)</a>}>
              <Field label="Nome"><input name="name" required defaultValue={me.org.name} /></Field>
              <Field label="Extração por IA" hint="Ao escolher um provedor, você autoriza o envio do documento inteiro (ou do seu texto) ao endereço indicado. Verifique contrato, retenção, LGPD e a licença dos documentos.">
                <select name="ai" defaultValue={me.org.ai_provider ?? ''}>
                  <option value="">Desligada: não enviar documentos a nenhuma IA</option>
                  {me.ai.providers.map((p) => <option key={p.id} value={p.id}>{p.label}, modelo {p.model}, em {p.host}</option>)}
                </select>
              </Field>
              {!me.ai.providers.length && <p className="small muted">Nenhum provedor configurado no servidor. A extração local e o registro manual funcionam normalmente.</p>}
            </Form>
          </div>
        )}
        {can('org.manage') && <Users />}
        {can('audit.read') && <AuditLog />}
      </div>
    </Page>
  );
}
