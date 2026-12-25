import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { createPortal } from 'react-dom';
import { ShieldCheck, MonitorSmartphone, Copy, Download, LogOut, CheckCircle2, XCircle, Link2, Unplug } from 'lucide-react';
import { api, downloadBlob } from '../api.js';
import { copyText, Field, Modal, Skeleton, toast, useBusy, useLoad } from './ui.jsx';
import { dateTime, relative } from '../format.js';

const REASON = { password: 'falsches Passwort', '2fa': 'falscher Code', setup: 'Konto angelegt' };

function device(ua = '') {
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : /curl|wget/i.test(ua) ? 'Skript' : 'Browser';
  const os = /iPhone|iPad/.test(ua) ? 'iOS' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Mac OS X/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : '';
  return [browser, os].filter(Boolean).join(' · ');
}

function RecoveryCodes({ codes }) {
  const text = codes.join('\n');
  return (
    <div className="stack">
      <div className="info-box" style={{ fontSize: 13.5 }}>
        Bewahre diese Codes sicher auf, etwa im Passwort-Manager oder ausgedruckt. Jeder Code funktioniert einmal, falls du keinen Zugriff auf die App hast.
        Sie werden nur jetzt angezeigt.
      </div>
      <div className="recovery-codes mono">{codes.map((c) => <span key={c}>{c}</span>)}</div>
      <div className="row">
        <button className="btn" onClick={() => copyText(text, 'Codes kopiert')}>
          <Copy size={14} /> Kopieren
        </button>
        <button className="btn" onClick={() => downloadBlob(new Blob([`Nexus – Wiederherstellungscodes\n${new Date().toLocaleString('de-DE')}\n\n${text}\n`], { type: 'text/plain' }), 'nexus-wiederherstellungscodes.txt')}>
          <Download size={14} /> Als Datei
        </button>
      </div>
    </div>
  );
}

export function TwoFactorSection({ Section, onDone }) {
  const { data: info, error: noInfo, reload: load } = useLoad('security', (signal) => api.get('/api/auth/security', signal));
  const [step, setStep] = useState(null);
  const [form, setForm] = useState({ password: '', code: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const f = (k, v) => setForm((x) => ({ ...x, [k]: v }));
  const close = () => { setStep(null); setForm({ password: '', code: '' }); setError(''); load(); if (step?.kind === 'codes') onDone?.(); };

  const call = async (fn) => {
    if (busy) return;
    setError('');
    setBusy(true);
    try { await fn(); } catch (e) { setError(e.message); } finally { setBusy(false); }
  };
  const start = () => call(async () => setStep({ kind: 'setup', ...(await api.post('/api/auth/2fa/setup', { password: form.password })) }));
  const enable = () => call(async () => setStep({ kind: 'codes', codes: (await api.post('/api/auth/2fa/enable', { code: form.code })).recovery }));
  const disable = () => call(async () => { await api.post('/api/auth/2fa/disable', form); toast('Zwei-Faktor-Anmeldung ausgeschaltet'); close(); });
  const regenerate = () => call(async () => setStep({ kind: 'codes', codes: (await api.post('/api/auth/2fa/recovery', { password: form.password })).recovery }));

  return (
    <Section icon={ShieldCheck} title="Zwei-Faktor-Anmeldung"
      description="Zusätzlich zum Passwort fragt Nexus nach einem Code aus einer Authenticator-App (z. B. Aegis, Google Authenticator, 1Password, Bitwarden).">
      {!info ? <Skeleton error={noInfo} onRetry={load} /> : info.twofactor ? (
        <>
          <div className="ok-box row" style={{ gap: 8 }}><CheckCircle2 size={16} /> Eingeschaltet · noch {info.recoveryLeft} Wiederherstellungscodes</div>
          <div className="row wrap">
            <button className="btn" onClick={() => setStep({ kind: 'regenerate' })}>Neue Wiederherstellungscodes</button>
            {!info.twofactorRequired && <button className="btn danger" onClick={() => setStep({ kind: 'disable' })}>Ausschalten</button>}
          </div>
          {info.twofactorRequired && <p className="hint">Ein Admin hat sie zur Pflicht gemacht, deshalb lässt sie sich nicht ausschalten.</p>}
        </>
      ) : (
        <>
          <div className="row" style={{ gap: 8, color: 'var(--warn)', fontWeight: 500 }}><XCircle size={16} /> Ausgeschaltet</div>
          <div><button className="btn primary" onClick={() => setStep({ kind: 'password' })}>Einrichten</button></div>
        </>
      )}

      {/* outside the settings column, see UserSettings.jsx */}
      {step && createPortal(
        <Modal title={step.kind === 'disable' ? 'Zwei-Faktor-Anmeldung ausschalten' : step.kind === 'regenerate' ? 'Neue Wiederherstellungscodes' : 'Zwei-Faktor-Anmeldung einrichten'}
          onClose={step.kind === 'codes' ? null : close} asks={false}
          footer={step.kind === 'codes' ? <><div className="spacer" /><button className="btn primary" onClick={close}>Ich habe die Codes gesichert</button></> : (
            <>
              <div className="spacer" />
              <button className="btn" onClick={close}>Abbrechen</button>
              {step.kind === 'password' && <button className="btn primary" disabled={busy || !form.password} onClick={start}>Weiter</button>}
              {step.kind === 'setup' && <button className="btn primary" disabled={busy || form.code.length < 6} onClick={enable}>Einschalten</button>}
              {step.kind === 'disable' && <button className="btn danger" disabled={busy || !form.password || !form.code} onClick={disable}>Ausschalten</button>}
              {step.kind === 'regenerate' && <button className="btn primary" disabled={busy || !form.password} onClick={regenerate}>Neue Codes erzeugen</button>}
            </>
          )}>
          <form className="stack" onSubmit={(e) => { e.preventDefault(); ({ password: start, setup: enable, disable, regenerate })[step.kind]?.(); }}>
            {step.kind === 'password' && (
              <>
                <div className="muted">Bestätige zuerst dein Passwort.</div>
                <Field field={{ key: 'password', label: 'Passwort', type: 'password' }} value={form.password} onChange={f} />
              </>
            )}
            {step.kind === 'setup' && (
              <>
                <div className="muted">1. Scanne den QR-Code mit deiner Authenticator-App.</div>
                <div className="twofa-setup">
                  <div className="twofa-qr" dangerouslySetInnerHTML={{ __html: step.qr }} />
                  <div className="stack" style={{ gap: 6, minWidth: 0 }}>
                    <span className="hint">Oder den Schlüssel von Hand eingeben:</span>
                    <code className="twofa-secret">{step.secret}</code>
                    <span className="hint">Typ: zeitbasiert (TOTP), 6 Ziffern, 30 Sekunden</span>
                  </div>
                </div>
                <div className="muted">2. Gib den 6-stelligen Code ein, den die App jetzt anzeigt.</div>
                <Field field={{ key: 'code', label: 'Code aus der App', placeholder: '123456' }} value={form.code} onChange={f} />
              </>
            )}
            {step.kind === 'disable' && (
              <>
                <div className="muted">Danach reicht wieder das Passwort zum Anmelden.</div>
                <Field field={{ key: 'password', label: 'Passwort', type: 'password' }} value={form.password} onChange={f} />
                <Field field={{ key: 'code', label: 'Code aus der App oder Wiederherstellungscode' }} value={form.code} onChange={f} />
              </>
            )}
            {step.kind === 'regenerate' && (
              <>
                <div className="muted">Die bisherigen Wiederherstellungscodes werden dabei ungültig.</div>
                <Field field={{ key: 'password', label: 'Passwort', type: 'password' }} value={form.password} onChange={f} />
              </>
            )}
            {step.kind === 'codes' && <RecoveryCodes codes={step.codes} />}
            <button type="submit" hidden />
          </form>
          {error && <div className="error-box" style={{ marginTop: 12 }}>{error}</div>}
        </Modal>,
        document.body,
      )}
    </Section>
  );
}

export const SSO_TEXT = {
  off: 'Die Anmeldung mit dem Firmenkonto ist nicht eingerichtet.',
  down: 'Der Anmeldedienst antwortet gerade nicht. Versuch es später noch einmal oder frag deinen Admin.',
  busy: 'Gerade laufen zu viele Anmeldungen. Versuch es in einer Minute noch einmal.',
  expired: 'Die Anmeldung hat zu lange gedauert oder wurde in einem anderen Browser begonnen. Versuch es noch einmal.',
  denied: 'Die Anmeldung wurde abgebrochen.',
  failed: 'Die Anmeldung mit dem Firmenkonto hat nicht geklappt. Den Grund findet dein Admin im Protokoll.',
  unknown: 'Dein Firmenkonto ist noch mit keinem Nexus-Konto verbunden. Melde dich mit deinem Passwort an und verbinde es unter Einstellungen → Sicherheit, oder frag deinen Admin.',
  exists: 'Ein Nexus-Konto mit deinem Namen gibt es schon. Melde dich dort mit deinem Passwort an und verbinde das Firmenkonto unter Einstellungen → Sicherheit.',
  name: 'Dein Firmenkonto liefert keinen brauchbaren Benutzernamen. Frag deinen Admin.',
  nogroup: 'Dein Firmenkonto ist in keiner Gruppe, die Nexus nutzen darf.',
  taken: 'Dieses Firmenkonto ist schon mit einem anderen Nexus-Konto verbunden.',
  linked: 'Dein Firmenkonto ist jetzt verbunden.',
};

/** only: the account has no password, so it cannot do without the company account */
export function SsoSection({ Section, only }) {
  const { data, error, reload } = useLoad('linked', (signal) => api.get('/api/auth/sso/linked', signal));
  const [params, setParams] = useSearchParams();
  const [result, setResult] = useState(null);
  const [busy, once] = useBusy();
  useEffect(() => {
    const code = params.get('sso');
    if (!code) return;
    setResult({ ok: code === 'linked', text: Object.hasOwn(SSO_TEXT, code) ? SSO_TEXT[code] : SSO_TEXT.failed });
    setParams((p) => { p.delete('sso'); return p; }, { replace: true });
  }, []);
  const link = once(async () => { try { window.location.assign((await api.post('/api/auth/sso/link')).url); } catch (e) { setResult({ ok: false, text: e.message }); } });
  const unlink = once(async () => {
    if (!window.confirm('Verbindung trennen? Danach meldest du dich wieder mit deinem Passwort an.')) return;
    try { await api.del('/api/auth/sso/link'); setResult(null); reload(); } catch (e) { setResult({ ok: false, text: e.message }); }
  });
  if (data && !data.sso && !data.linked && !result) return null;
  return (
    <Section title="Firmenkonto" description={only ? 'Du meldest dich nur damit an, ein Nexus-Passwort hast du nicht.' : 'Ist es verbunden, meldest du dich damit statt mit dem Passwort an.'}>
      {!data ? <Skeleton error={error} onRetry={reload} /> : data.linked ? (
        <>
          <div className="ok-box row" style={{ gap: 8 }}><CheckCircle2 size={16} /> Verbunden{data.linked.name ? ` mit ${data.linked.name}` : ''} seit {dateTime(data.linked.linked_at)}</div>
          {!only && <div><button className="btn" onClick={unlink} disabled={busy}><Unplug size={15} /> Trennen</button></div>}
        </>
      ) : data.sso && (window.HomelabApp ? <p className="muted">Verbinden kannst du es nur im Browser, nicht in der Nexus-App.</p> : <div><button className="btn primary" onClick={link} disabled={busy}><Link2 size={15} /> {data.sso.name} verbinden</button></div>)}
      {result && <div className={result.ok ? 'ok-box' : 'error-box'}>{result.text}</div>}
    </Section>
  );
}

export function SessionsSection({ Section }) {
  const { data: info, error, reload: load } = useLoad('security', (signal) => api.get('/api/auth/security', signal));

  const end = async (id) => {
    try { await api.del(`/api/auth/sessions/${id}`); load(); } catch (e) { toast(`Das Gerät ist noch angemeldet: ${e.message}`, true); }
  };
  const endOthers = async () => {
    if (!window.confirm('Alle anderen Geräte abmelden?')) return;
    try {
      const r = await api.del('/api/auth/sessions');
      toast(`${r.removed} ${r.removed === 1 ? 'Sitzung' : 'Sitzungen'} beendet`);
      load();
    } catch (e) { toast(`Die anderen Geräte sind noch angemeldet: ${e.message}`, true); }
  };

  return (
    <Section icon={MonitorSmartphone} title="Sitzungen und Anmeldungen"
      description={info ? `Nach ${info.lockout.perIp} Fehlversuchen von einer IP-Adresse oder ${info.lockout.perUser} für ein Konto wird die Anmeldung für ${info.lockout.minutes} Minuten gesperrt. Adressen, von denen du dich schon angemeldet hast, sperrt nur der IP-Zähler.` : null}>
      {!info ? <Skeleton error={error} onRetry={load} /> : (
        <div className="grid grid-2">
          <div>
            <div className="row wrap" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
              <span className="hint">Angemeldete Geräte</span>
              {info.sessions.length > 1 && <button className="btn sm" onClick={endOthers}><LogOut size={13} /> Alle anderen abmelden</button>}
            </div>
            <div className="dash-list session-list" style={{ padding: 0 }}>
              {info.sessions.map((s) => (
                <div key={s.id} className="dash-row">
                  <MonitorSmartphone size={15} className="faint" />
                  <span className="dash-row-main">
                    <strong>{device(s.user_agent)}{s.current && <span className="badge ok" style={{ marginLeft: 8 }}>dieses Gerät</span>}</strong>
                    <small>{s.ip || 'unbekannte IP'} · aktiv {relative(s.last_seen || s.created_at)} · seit {s.created_at ? dateTime(s.created_at) : 'früher'}</small>
                  </span>
                  {!s.current && <button className="btn sm ghost" onClick={() => end(s.id)}>Abmelden</button>}
                </div>
              ))}
            </div>
          </div>
          <div>
            <div className="row wrap" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
              <span className="hint">Letzte Anmeldeversuche</span>
              <span className={`badge ${info.failed30 ? 'warn' : ''}`}>{info.failed30} fehlgeschlagen in 30 Tagen</span>
            </div>
            <div className="dash-list login-log" style={{ padding: 0 }}>
              {!info.logins.length && <div className="faint">Noch keine Einträge.</div>}
              {info.logins.map((l, i) => (
                <div key={i} className="dash-row">
                  {l.ok ? <CheckCircle2 size={15} style={{ color: 'var(--ok)' }} /> : <XCircle size={15} style={{ color: 'var(--err)' }} />}
                  <span className="dash-row-main">
                    <strong>{l.username || '–'} <span className="faint mono" style={{ fontWeight: 400 }}>{l.ip}</span></strong>
                    <small>{l.ok ? (l.reason === 'setup' ? 'Konto angelegt' : 'erfolgreich') : REASON[l.reason] || 'fehlgeschlagen'} · {dateTime(l.ts)}</small>
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </Section>
  );
}
