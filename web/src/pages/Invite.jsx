import { useState } from 'react';
import { api } from '../api.js';
import NexusLogo from '../components/NexusLogo.jsx';
import { useBusy, useLoad } from '../components/ui.jsx';

// /invite#<token>, from the mail of an admin (Einstellungen → Benutzer): choose a password and be signed in.
// The token is behind the #, so the browser never sends it as part of an address.
// signedIn: somebody who is signed in in this browser at the moment
export default function Invite({ signedIn, onDone, onLogin }) {
  const [token] = useState(() => window.location.hash.slice(1));
  const { data: account, error: refused, reload } = useLoad(token, () => api.post('/api/auth/invite', { token }));
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const [error, setError] = useState('');
  const [busy, once] = useBusy();

  const submit = once(async () => {
    setError('');
    if (password !== repeat) return setError('Die Passwörter stimmen nicht überein');
    try {
      await api.post('/api/auth/invite/accept', { token, password });
      await onDone();
    } catch (e) { setError(e.message); }
    return undefined;
  });
  const head = (title, text) => (
    <div>
      <div className="brand-logo" style={{ width: 42, height: 42, borderRadius: 'calc(11px * var(--round))' }}><NexusLogo size={26} /></div>
      <h1>{title}</h1>
      <div className="muted">{text}</div>
    </div>
  );

  if (!account && !refused) return <div className="center-screen"><div className="spinner" /></div>;
  if (!account) {
    return (
      <div className="center-screen">
        <div className="card login-card stack">
          {head(refused.status === 410 ? 'Einladung ungültig' : 'Einladung', refused.message)}
          {refused.status !== 410 && <button type="button" className="btn primary" style={{ height: 40 }} onClick={reload}>Erneut versuchen</button>}
          <button type="button" className="btn" style={{ height: 40 }} onClick={onLogin}>{signedIn ? 'Zu Nexus' : 'Zur Anmeldung'}</button>
        </div>
      </div>
    );
  }
  return (
    <div className="center-screen">
      <form className="card login-card stack" onSubmit={submit}>
        {head('Willkommen bei Nexus', <>Dein Benutzername ist <strong>{account.username}</strong>. Leg jetzt dein Passwort fest, danach bist du angemeldet.</>)}
        {signedIn && signedIn !== account.username && <div className="info-box">In diesem Browser ist gerade {signedIn} angemeldet und wird dabei abgelöst.</div>}
        <input type="text" name="username" autoComplete="username" value={account.username} readOnly hidden />
        <label className="field">Passwort
          <input type="password" autoFocus value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" minLength={8} required />
          <span className="hint">Mindestens 8 Zeichen</span>
        </label>
        <label className="field">Passwort wiederholen
          <input type="password" value={repeat} onChange={(e) => setRepeat(e.target.value)} autoComplete="new-password" required />
        </label>
        {error && <div className="error-box">{error}</div>}
        <button className="btn primary" disabled={busy} style={{ height: 40 }}>Passwort festlegen</button>
      </form>
    </div>
  );
}
