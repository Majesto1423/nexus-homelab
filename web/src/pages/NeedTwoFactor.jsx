import { api } from '../api.js';
import { BrandLogo } from '../components/NexusLogo.jsx';
import { TwoFactorSection } from '../components/SecuritySettings.jsx';
import { ToastHost, toast } from '../components/ui.jsx';

const Plain = ({ children }) => <div className="stack">{children}</div>;

export default function NeedTwoFactor({ user, onDone }) {
  const logout = () => api.post('/api/auth/logout').then(onDone, (e) => toast(e.message, true));
  return (
    <div className="center-screen">
      <div className="card login-card stack">
        <div>
          <BrandLogo size={42} />
          <h1>Zwei-Faktor-Anmeldung einrichten</h1>
          <div className="muted">Dein Admin verlangt sie für das Konto {user.username}. Du brauchst eine Authenticator-App auf dem Handy, zum Beispiel Aegis, Google Authenticator oder Bitwarden. Danach geht es weiter.</div>
        </div>
        <TwoFactorSection Section={Plain} onDone={onDone} />
        <button type="button" className="link-btn" onClick={logout}>Abmelden</button>
      </div>
      <ToastHost />
    </div>
  );
}
