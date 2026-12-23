import '@fontsource/ibm-plex-sans/400.css';
import '@fontsource/ibm-plex-sans/500.css';
import '@fontsource/ibm-plex-sans/600.css';
import '@fontsource/ibm-plex-sans-condensed/600.css';
import './styles.css';
import { StrictMode, useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Link, NavLink, Route, Routes, useLocation } from 'react-router-dom';
import { api, setCsrf } from './api';
import { SessionContext, useSession, type Me } from './ui';
import { ROLES } from '../shared/labels';
import { InvitePage, LoginPage } from './pages/Auth';
import { Dashboard } from './pages/Dashboard';
import { RequestList } from './pages/Requests';
import { RequestDetail } from './pages/RequestDetail';
import { Rooms } from './pages/Rooms';
import { RoomDetail } from './pages/RoomDetail';
import { EquipmentList } from './pages/Equipment';
import { EquipmentDetail } from './pages/EquipmentDetail';
import { Documents } from './pages/Documents';
import { References } from './pages/References';
import { Settings } from './pages/Settings';

const LINKS = [
  ['/', 'Painel'], ['/aquisicoes', 'Aquisições'], ['/ambientes', 'Ambientes'], ['/equipamentos', 'Equipamentos'],
  ['/documentos', 'Documentos'], ['/referencias', 'Referências'], ['/configuracoes', 'Configurações'],
] as const;

function Shell() {
  const { me } = useSession();
  const location = useLocation();
  const [more, setMore] = useState(false);
  useEffect(() => { window.scrollTo(0, 0); setMore(false); }, [location.pathname]);
  const logout = async () => {
    await api('POST', '/auth/logout').catch(() => {});
    window.location.assign('/');
  };
  const brand = <Link to="/" className="brand" style={{ textDecoration: 'none', color: '#fff' }}><img src="/icon.svg" alt="" />InfraCheck</Link>;
  return (
    <div className="shell">
      <div className="topbar">{brand}<button onClick={logout}>Sair</button></div>
      <nav className={`nav ${more ? 'open' : ''}`} aria-label="Principal">
        {brand}
        {LINKS.map(([to, label], i) => <NavLink key={to} to={to} end={to === '/'} className={i >= 4 ? 'extra' : undefined}>{label}</NavLink>)}
        <button className="more" aria-expanded={more} onClick={() => setMore(!more)}>Mais</button>
        <div className="who">
          <div><strong>{me.user.name}</strong></div>
          <div>{ROLES[me.user.role]}</div>
          <div>{me.org.name}</div>
          <button onClick={logout}>Sair</button>
        </div>
      </nav>
      <main className="main">
        <Routes>
          <Route path="/" element={<Dashboard />} />
          <Route path="/aquisicoes" element={<RequestList />} />
          <Route path="/aquisicoes/:id" element={<RequestDetail />} />
          <Route path="/ambientes" element={<Rooms />} />
          <Route path="/ambientes/:id" element={<RoomDetail />} />
          <Route path="/equipamentos" element={<EquipmentList />} />
          <Route path="/equipamentos/:id" element={<EquipmentDetail />} />
          <Route path="/documentos" element={<Documents />} />
          <Route path="/referencias" element={<References />} />
          <Route path="/configuracoes" element={<Settings />} />
          <Route path="*" element={<p>Página não encontrada. <Link to="/">Voltar ao painel</Link></p>} />
        </Routes>
      </main>
    </div>
  );
}

function App() {
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  const location = useLocation();
  const refresh = useCallback(async () => {
    try {
      const data = await api<Me>('GET', '/auth/me');
      setCsrf(data.csrf);
      setMe(data);
    } catch {
      setCsrf('');
      setMe(null);
    }
  }, []);
  useEffect(() => {
    void refresh();
    const expired = () => { setCsrf(''); setMe(null); };
    window.addEventListener('infracheck:expired', expired);
    return () => window.removeEventListener('infracheck:expired', expired);
  }, [refresh]);

  if (location.pathname.startsWith('/convite/')) return <InvitePage />;
  if (me === undefined) return <p style={{ padding: 24 }}>Carregando…</p>;
  if (me === null) return <LoginPage onDone={refresh} />;
  return <SessionContext.Provider value={{ me, refresh }}><Shell /></SessionContext.Provider>;
}

createRoot(document.getElementById('root')!).render(
  <StrictMode><BrowserRouter><App /></BrowserRouter></StrictMode>,
);
