import { useState, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { api, useLoad } from '../api';
import { Field, Form, Loading, StatusTag, str } from '../ui';
import { DISCLAIMER, ROLES, type Role } from '../../shared/labels';

function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className="auth">
      <aside>
        <div className="brand" style={{ padding: 0 }}><img src="/icon.svg" alt="" />InfraCheck</div>
        <h1>Descubra o que falta na sala antes de comprar o equipamento.</h1>
        <div className="sample" aria-label="Exemplo ilustrativo">
          <div className="row between"><strong>Tensão de alimentação</strong><StatusTag status="divergente" /></div>
          <div className="confront">
            <div><h4>O equipamento exige</h4><div className="value">380 V</div><div className="small muted">Manual, p. 12</div></div>
            <div><h4>A sala oferece</h4><div className="value">220 V</div><div className="small muted">Medição verificada</div></div>
          </div>
          <div className="small muted" style={{ marginTop: 8 }}>Exemplo ilustrativo, com valores fictícios.</div>
        </div>
        <p className="small">{DISCLAIMER}</p>
      </aside>
      <main>{children}</main>
    </div>
  );
}

export function LoginPage({ onDone }: { onDone: () => Promise<void> }) {
  const config = useLoad<{ allowSignup: boolean }>('/auth/config');
  const location = useLocation();
  const [signup, setSignup] = useState(location.pathname === '/cadastro');
  return (
    <AuthLayout>
      {signup ? (
        <Form key="signup" submit="Criar instituição" onSubmit={async (d) => {
          await api('POST', '/auth/signup', { orgName: str(d, 'orgName'), orgKind: str(d, 'orgKind'), name: str(d, 'name'), email: str(d, 'email'), password: str(d, 'password') });
          await onDone();
        }} extra={<button type="button" className="link" onClick={() => setSignup(false)}>Já tenho conta</button>}>
          <h2>Cadastrar instituição</h2>
          <Field label="Nome da instituição"><input name="orgName" required autoComplete="organization" /></Field>
          <Field label="Tipo">
            <select name="orgKind">
              <option value="hospital">Hospital</option><option value="clinica">Clínica</option><option value="laboratorio">Laboratório</option>
              <option value="rede">Rede de saúde</option><option value="governo">Órgão público</option>
            </select>
          </Field>
          <Field label="Seu nome"><input name="name" required autoComplete="name" /></Field>
          <Field label="E-mail"><input name="email" type="email" required autoComplete="email" /></Field>
          <Field label="Senha" hint="Ao menos 10 caracteres."><input name="password" type="password" required minLength={10} autoComplete="new-password" /></Field>
        </Form>
      ) : (
        <Form key="login" submit="Entrar" onSubmit={async (d) => {
          await api('POST', '/auth/login', { email: str(d, 'email'), password: str(d, 'password') });
          await onDone();
        }} extra={config.data?.allowSignup && <button type="button" className="link" onClick={() => setSignup(true)}>Cadastrar instituição</button>}>
          <h2>Entrar</h2>
          <Field label="E-mail"><input name="email" type="email" required autoComplete="email" /></Field>
          <Field label="Senha"><input name="password" type="password" required autoComplete="current-password" /></Field>
        </Form>
      )}
    </AuthLayout>
  );
}

export function InvitePage() {
  const token = useLocation().pathname.split('/').pop()!;
  const invite = useLoad<{ email: string; orgName: string; role: Role; purpose: 'invite' | 'reset' }>(`/auth/invite/${encodeURIComponent(token)}`);
  const data = invite.data;
  return (
    <AuthLayout>
      {!data ? <Loading error={invite.error} /> : (
        <Form submit={data.purpose === 'reset' ? 'Definir nova senha' : 'Criar minha conta'} onSubmit={async (d) => {
          await api('POST', `/auth/invite/${encodeURIComponent(token)}`, { name: str(d, 'name') || undefined, password: str(d, 'password') });
          window.location.assign('/');
        }}>
          <h2>{data.purpose === 'reset' ? 'Nova senha' : `Convite de ${data.orgName}`}</h2>
          <p className="muted">{data.email}{data.purpose === 'invite' && ` · perfil ${ROLES[data.role]}`}</p>
          {data.purpose === 'invite' && <Field label="Seu nome"><input name="name" required autoComplete="name" /></Field>}
          <Field label="Senha" hint="Ao menos 10 caracteres."><input name="password" type="password" required minLength={10} autoComplete="new-password" /></Field>
        </Form>
      )}
    </AuthLayout>
  );
}
