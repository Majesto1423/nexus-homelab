import { useCallback, useEffect, useState } from 'react';
import { Link, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { MapPinOff } from 'lucide-react';
import { api } from './api.js';
import { setUser } from './access.js';
import { setBrand } from './brand.js';
import { lazy } from './lazy.jsx';
import Layout from './components/Layout.jsx';
import Login from './pages/Login.jsx';
import Invite from './pages/Invite.jsx';
import Welcome from './pages/Welcome.jsx';
import NeedTwoFactor from './pages/NeedTwoFactor.jsx';

const RELOADED = 'hl-chunk-reload';
const page = (load) => lazy(() => load().then((m) => {
  try { sessionStorage.removeItem(RELOADED); } catch {}
  return m;
}, (e) => {
  // after an update the old chunk names are gone: reload once to pick up the new build
  let first = false;
  try { first = !sessionStorage.getItem(RELOADED); sessionStorage.setItem(RELOADED, '1'); } catch {}
  if (!first) throw e;
  window.location.reload();
  return new Promise(() => {});
}));

const Dashboard = page(() => import('./pages/Dashboard.jsx'));
const Proxmox = page(() => import('./pages/Proxmox.jsx'));
const Services = page(() => import('./pages/Services.jsx'));
const ServiceView = page(() => import('./pages/ServiceView.jsx'));
const ServiceDetail = page(() => import('./pages/ServiceDetail.jsx'));
const Rack = page(() => import('./pages/Rack.jsx'));
const Docs = page(() => import('./pages/Docs.jsx'));
const Letters = page(() => import('./pages/Letters.jsx'));
const Network = page(() => import('./pages/Network.jsx'));
const NetworkDevice = page(() => import('./pages/NetworkDevice.jsx'));
const Inventory = page(() => import('./pages/Inventory.jsx'));
const Files = page(() => import('./pages/Files.jsx'));
const Settings = page(() => import('./pages/Settings.jsx'));
const Photos = page(() => import('./pages/Photos.jsx'));
const Media = page(() => import('./pages/Media.jsx'));
const Games = page(() => import('./pages/Games.jsx'));
const Finance = page(() => import('./pages/Finance.jsx'));
const Travel = page(() => import('./pages/Travel.jsx'));
const Music = page(() => import('./pages/Music.jsx'));
const Journal = page(() => import('./pages/Journal.jsx'));
const Planner = page(() => import('./pages/Planner.jsx'));
const Food = page(() => import('./pages/Food.jsx'));
const Wishlist = page(() => import('./pages/Wishlist.jsx'));
const Draw = page(() => import('./pages/Draw.jsx'));

export default function App() {
  const [auth, setAuth] = useState(null);
  const { pathname } = useLocation();
  const navigate = useNavigate();

  const refresh = useCallback(() => api.get('/api/auth/status').then((a) => { setUser(a.user); setBrand(a.brand); setAuth(a); })
    .catch(() => setAuth((a) => (a?.expired ? { ...a, offline: true } : { user: null, setupRequired: false, offline: true }))), []);

  useEffect(() => {
    refresh();
    const onUnauthorized = () => setAuth((a) => (a?.user ? { ...a, expired: true } : a));
    window.addEventListener('hl:unauthorized', onUnauthorized);
    return () => window.removeEventListener('hl:unauthorized', onUnauthorized);
  }, [refresh]);

  if (!auth) return <div className="center-screen"><div className="spinner" /></div>;
  if (pathname === '/invite') {
    const home = () => navigate('/', { replace: true });
    return <Invite signedIn={auth.user?.username} onDone={() => refresh().then(home)} onLogin={home} />;
  }
  if (!auth.user) return <Login setup={auth.setupRequired} offline={auth.offline} sso={auth.sso} onDone={refresh} />;

  // the page stays underneath, so nothing typed is lost
  return (
    <>
      {auth.expired && <Login again={auth.user.username} offline={auth.offline} onDone={refresh} />}
      {auth.user.needsTwofactor ? <NeedTwoFactor user={auth.user} onDone={refresh} /> : auth.chooseModules ? <Welcome onDone={refresh} /> : <Pages user={auth.user} onLogout={refresh} />}
    </>
  );
}

function NotFound() {
  return (
    <div className="card empty">
      <MapPinOff size={28} />
      <div>Diese Seite gibt es nicht.</div>
      <div className="faint" style={{ marginTop: 6 }}>Vielleicht ist die Adresse vertippt oder der Link veraltet.</div>
      <Link className="btn sm" style={{ marginTop: 12 }} to="/">Zum Dashboard</Link>
    </div>
  );
}

function Pages({ user, onLogout }) {
  return (
    <Routes>
      <Route element={<Layout key={user.id} user={user} onLogout={onLogout} />}>
        <Route index element={<Dashboard />} />
        <Route path="proxmox" element={<Proxmox />} />
        <Route path="proxmox/:type/:vmid" element={<Proxmox />} />
        <Route path="services" element={<Services />} />
        <Route path="services/:id" element={<ServiceDetail />} />
        <Route path="services/:id/view" element={<ServiceView />} />
        <Route path="rack" element={<Rack />} />
        <Route path="docs" element={<Docs />} />
        <Route path="docs/:id" element={<Docs />} />
        <Route path="docs/briefe" element={<Letters />} />
        <Route path="docs/briefe/:id" element={<Letters />} />
        <Route path="network" element={<Network />} />
        <Route path="network/:id" element={<NetworkDevice />} />
        <Route path="inventory" element={<Inventory />} />
        <Route path="files/*" element={<Files />} />
        <Route path="photos" element={<Photos />} />
        <Route path="media" element={<Media />} />
        <Route path="media/:id" element={<Media />} />
        <Route path="games" element={<Games />} />
        <Route path="games/:id" element={<Games />} />
        <Route path="finance" element={<Finance />} />
        <Route path="finance/:tab" element={<Finance />} />
        <Route path="travel" element={<Travel />} />
        <Route path="travel/:id" element={<Travel />} />
        <Route path="travel/:id/:tab" element={<Travel />} />
        <Route path="music" element={<Music />} />
        <Route path="music/:tab" element={<Music />} />
        <Route path="music/:tab/:id" element={<Music />} />
        <Route path="draw" element={<Draw />} />
        <Route path="draw/:id" element={<Draw />} />
        <Route path="journal" element={<Journal />} />
        <Route path="journal/:date" element={<Journal />} />
        <Route path="food" element={<Food />} />
        <Route path="food/:tab" element={<Food />} />
        <Route path="food/:tab/:id" element={<Food />} />
        <Route path="food/:tab/:id/:action" element={<Food />} />
        <Route path="wishlist" element={<Wishlist />} />
        <Route path="planner" element={<Planner />} />
        <Route path="planner/:tab" element={<Planner />} />
        <Route path="settings" element={<Settings />} />
        <Route path="settings/:section" element={<Settings />} />
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  );
}
