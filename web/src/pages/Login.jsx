import { useEffect, useState } from 'react';
import { ShieldCheck, ArrowLeft, Fingerprint } from 'lucide-react';
import { SOURCE_URL } from '../source.js';
import { BrandLogo } from '../components/NexusLogo.jsx';
import { SSO_TEXT } from '../components/SecuritySettings.jsx';
import { api } from '../api.js';
import { useBrand } from '../brand.js';

// where the company sign-in left off; read once, before the address is cleaned up
function takeCode() {
  const url = new URL(window.location.href);
  const code = url.searchParams.get('sso');
  if (!code) return '';
  url.searchParams.delete('sso');
  window.history.replaceState(window.history.state, '', url);
  return Object.hasOwn(SSO_TEXT, code) ? SSO_TEXT[code] : SSO_TEXT.failed;
}

export default function Login({ setup, offline, again, sso: offered, onDone }) {
  const brand = useBrand();
  const [sso, setSso] = useState(offered || null);
  const [byPassword, setByPassword] = useState(false);
  const [username, setUsername] = useState(setup ? 'admin' : again || '');
  const [password, setPassword] = useState('');
  const [password2, setPassword2] = useState('');
  const [ticket, setTicket] = useState(null);
  const [code, setCode] = useState('');
  const [recovery, setRecovery] = useState(false);
  const [error, setError] = useState('');
  const [left, setLeft] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e) => {
    e.preventDefault();
    setError('');
    if (setup && password !== password2) return setError('Die Passwörter stimmen nicht überein');
    setBusy(true);
    try {
      if (ticket) {
        const r = await api.post('/api/auth/login/2fa', { ticket, code });
        if (r.recoveryUsed) {
          window.alert(`Wiederherstellungscode verwendet. Es sind noch ${r.recoveryLeft} Codes übrig.${r.recoveryLeft <= 3 ? '\n\nErzeuge unter Einstellungen → Sicherheit neue Codes.' : ''}`);
        }
        onDone();
      } else {
        const r = await api.post(setup ? '/api/auth/setup' : '/api/auth/login', { username, password });
        if (r.twofactor) {
          setTicket(r.ticket);
          setPassword('');
        } else {
          onDone();
        }
      }
    } catch (err) {
      setError(err.message);
      if (ticket && err.status === 401 && /Passwort/.test(err.message)) { setTicket(null); setCode(''); }
    } finally {
      setBusy(false);
    }
  };

  const back = () => { setTicket(null); setCode(''); setRecovery(false); setError(''); };

  useEffect(() => { const text = takeCode(); if (text) setLeft(text); }, []);
  // The page underneath must stay, so the company sign-in goes on in a tab of its own.
  useEffect(() => {
    if (!again) return undefined;
    const look = () => document.visibilityState === 'visible' && api.get('/api/auth/status').then((a) => { if (a.user) onDone(); else setSso(a.sso || null); }).catch(() => {});
    look();
    document.addEventListener('visibilitychange', look);
    return () => document.removeEventListener('visibilitychange', look);
  }, [again]);

  // the page underneath can't be seen or used meanwhile: no shortcuts either, Escape would close its windows
  useEffect(() => {
    if (!again) return undefined;
    const hold = (e) => e.stopImmediatePropagation();
    document.documentElement.classList.add('signed-out');
    window.addEventListener('keydown', hold, true);
    return () => {
      document.documentElement.classList.remove('signed-out');
      window.removeEventListener('keydown', hold, true);
    };
  }, [again]);
  const screen = `center-screen ${again ? 'sign-in-again' : ''}`;

  const withPassword = !sso?.only || byPassword;

  if (ticket) {
    return (
      <div className={screen}>
        <form className="card login-card stack" onSubmit={submit}>
          <div>
            <div className="brand-logo" style={{ width: 42, height: 42, borderRadius: 'calc(11px * var(--round))' }}><ShieldCheck size={22} /></div>
            <h1>Bestätigungscode</h1>
            <div className="muted">
              {recovery ? 'Gib einen deiner Wiederherstellungscodes ein. Jeder Code funktioniert nur einmal.' : 'Öffne deine Authenticator-App und gib den 6-stelligen Code für Nexus ein.'}
            </div>
          </div>
          <label className="field">{recovery ? 'Wiederherstellungscode' : 'Code'}
            <input autoFocus value={code} onChange={(e) => setCode(e.target.value)} required
              className={recovery ? 'mono' : 'mono login-code'}
              inputMode={recovery ? 'text' : 'numeric'} autoComplete="one-time-code"
              placeholder={recovery ? 'xxxx-xxxx' : '123456'} maxLength={recovery ? 12 : 7} />
          </label>
          {error && <div className="error-box">{error}</div>}
          <button className="btn primary" disabled={busy} style={{ height: 40 }}>Bestätigen</button>
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <button type="button" className="link-btn" onClick={back}><ArrowLeft size={13} style={{ verticalAlign: -2 }} /> Zurück</button>
            <button type="button" className="link-btn" onClick={() => { setRecovery(!recovery); setCode(''); setError(''); }}>
              {recovery ? 'Code aus der App verwenden' : 'Kein Zugriff auf die App?'}
            </button>
          </div>
        </form>
      </div>
    );
  }

  return (
    <div className={screen}>
      <form className="card login-card stack" onSubmit={submit}>
        <div>
          <BrandLogo size={42} />
          <h1>{setup ? 'Willkommen bei Nexus' : again ? 'Bitte neu anmelden' : brand.name ? `Bei ${brand.name} anmelden` : 'Anmelden'}</h1>
          <div className="muted">
            {setup ? 'Lege zuerst dein Admin-Konto an.'
              : again ? 'Deine Anmeldung ist abgelaufen oder wurde beendet. Danach geht es an derselben Stelle weiter, und was du geschrieben hast, ist noch da.'
                : 'Melde dich mit deinem Benutzerkonto an.'}
          </div>
        </div>
        {offline && <div className="error-box">Server nicht erreichbar.</div>}
        {left && !error && <div className="error-box">{left}</div>}
        {sso && (
          <>
            {window.HomelabApp ? <div className="hint">Die Anmeldung mit {sso.name} geht nur im Browser, nicht in der Nexus-App.</div>
              : <a className={`btn ${withPassword ? '' : 'primary'} login-sso`} href={`/api/auth/sso/start?next=${encodeURIComponent(again ? '/' : `${window.location.pathname}${window.location.search}`)}`} target={again ? '_blank' : undefined} rel={again ? 'noopener' : undefined}><Fingerprint size={17} /> Mit {sso.name} anmelden</a>}
            {again && !window.HomelabApp && <span className="hint">Das öffnet einen neuen Tab. Komm danach hierher zurück.</span>}
            {withPassword ? !window.HomelabApp && <div className="login-or"><span>oder mit Passwort</span></div>
              : <button type="button" className="link-btn" onClick={() => setByPassword(true)}>Als Admin mit Passwort anmelden</button>}
          </>
        )}
        {withPassword && <>
        <label className="field">Benutzername
          <input autoFocus={!again} value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" required />
        </label>
        <label className="field">Passwort
          <input type="password" autoFocus={Boolean(again)} value={password} onChange={(e) => setPassword(e.target.value)} autoComplete={setup ? 'new-password' : 'current-password'} required />
          {setup && <span className="hint">Mindestens 8 Zeichen</span>}
        </label>
        {setup && (
          <label className="field">Passwort wiederholen
            <input type="password" value={password2} onChange={(e) => setPassword2(e.target.value)} autoComplete="new-password" required />
          </label>
        )}
        {error && <div className="error-box">{error}</div>}
        <button className="btn primary" disabled={busy} style={{ height: 40 }}>{setup ? 'Konto anlegen' : 'Anmelden'}</button>
        </>}
        <a className="hint" href={SOURCE_URL} target="_blank" rel="noopener noreferrer" style={{ textAlign: 'center' }}>Quellcode (AGPL-3.0)</a>
      </form>
    </div>
  );
}
