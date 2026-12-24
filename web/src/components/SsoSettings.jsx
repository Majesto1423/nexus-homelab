import { useState } from 'react';
import { Copy, Plus, Trash2 } from 'lucide-react';
import { Link } from 'react-router-dom';
import { api } from '../api.js';
import { Field, Skeleton, copyText, useBusy, useLoad } from './ui.jsx';
import { Guide, NumberRow, Pill, Result, SetCard, ToggleRow, secretPh } from './settingsUi.jsx';

const formOf = (c) => ({ ...c, address: c.address || window.location.origin, clientSecret: '' });

export default function SsoSettings({ onSaved }) {
  const { data: saved, setData, error, reload } = useLoad('oidc', (signal) => api.get('/api/settings/oidc', signal));
  const { data: groups, error: noGroups } = useLoad('groups', (signal) => api.get('/api/users', signal).then((r) => r.groups));
  const [edited, setEdited] = useState(null);
  const [result, setResult] = useState(null);
  const [busy, once] = useBusy();

  if (!saved) return <Skeleton lines={6} error={error} onRetry={reload} />;
  const form = edited || formOf(saved);
  const dirty = JSON.stringify(form) !== JSON.stringify(formOf(saved));
  const set = (k, v) => setEdited({ ...form, [k]: v });
  const setMap = (i, patch) => set('map', form.map.map((m, n) => (n === i ? { ...m, ...patch } : m)));
  const redirect = `${form.address.trim().replace(/\/$/, '')}/api/auth/sso/callback`;

  const save = once(async (_, at) => {
    setResult(null);
    try {
      const next = await api.put('/api/settings/oidc', form);
      setData(next); setEdited(null);
      onSaved(next.enabled ? { name: next.name, only: next.onlySso } : null);
      setResult({ at, ok: true, text: 'Gespeichert.' });
    } catch (e) { setResult({ at, ok: false, text: e.message }); }
  });
  const test = once(async () => {
    setResult(null);
    try {
      const r = await api.post('/api/settings/oidc/test', form);
      setResult({ at: 0, ok: true, text: `${r.issuer} antwortet. Angemeldet wird unter ${r.host}.${r.groups === false && form.map.length ? ` Der Dienst nennt kein Feld „${form.groupClaim}“. Prüfe, ob er die Gruppen mitschickt.` : ''}` });
    } catch (e) { setResult({ at: 0, ok: false, text: e.message }); }
  });
  // one form in three cards: the answer shows up where the button is
  const resultIn = (at) => <Result value={result?.at === at ? result : null} />;
  const foot = (at) => (
    <>
      {at === 0 && <button type="button" className="btn ghost" onClick={test} disabled={busy || !form.issuer.trim()}>Verbindung testen</button>}
      <div className="spacer" />
      {dirty && <span className="hint set-dirty">Ungespeicherte Änderungen</span>}
      <button type="button" className="btn primary" onClick={(e) => save(e, at)} disabled={busy || !dirty}>Speichern</button>
    </>
  );
  return (
    <>
      <SetCard title="Anmeldedienst" nav="Dienst" status={<Pill info={saved.enabled ? { tone: 'ok', text: 'Eingeschaltet' } : { tone: 'off', text: 'Ausgeschaltet' }} />}
        description="Alle melden sich mit dem Konto an, das sie schon haben. Geht mit jedem Dienst, der OpenID Connect spricht: Microsoft Entra ID, Google Workspace, Keycloak, Authentik, Authelia …"
        actions={foot(0)}>
        <Guide open={!saved.issuer}>
          <li><span>Lege beim Anmeldedienst eine neue Anwendung vom Typ <b>Web</b> an (OpenID Connect, Authorization Code).</span></li>
          <li>
            <span>Trage dort als Rückleitungs-Adresse (Redirect-URI) ein:</span>
            <span className="row" style={{ gap: 6, minWidth: 0 }}><code className="br-any">{redirect}</code><button type="button" className="btn sm icon" onClick={() => copyText(redirect, 'Adresse kopiert')} title="Kopieren" aria-label="Rückleitungs-Adresse kopieren"><Copy size={14} /></button></span>
          </li>
          <li><span>Übernimm Adresse, Client-ID und Client-Secret hierher und teste die Verbindung.</span></li>
          <li><span>Verbinde dein eigenes Konto unter <Link to="/settings/security">Sicherheit</Link>, bevor du Passwörter abschaltest.</span></li>
        </Guide>
        <div className="set-rows">
          <ToggleRow title="Anmeldung mit dem Firmenkonto" value={form.enabled} onChange={(v) => set('enabled', v)} />
        </div>
        <div className="form-grid">
          <Field field={{ key: 'issuer', label: 'Adresse des Dienstes (Issuer)', placeholder: 'https://login.example.de/realms/firma', full: true, hint: 'Entra ID: https://login.microsoftonline.com/MANDANT-ID/v2.0 · Google: https://accounts.google.com' }} value={form.issuer} onChange={set} />
          <Field field={{ key: 'clientId', label: 'Client-ID' }} value={form.clientId} onChange={set} />
          <Field field={{ key: 'clientSecret', label: 'Client-Secret', type: 'password', placeholder: secretPh(saved.hasSecret && form.issuer === saved.issuer) }} value={form.clientSecret} onChange={set} />
          <Field field={{ key: 'address', label: 'Adresse von Nexus', placeholder: 'https://nexus.example.de', hint: 'So, wie sie alle im Browser aufrufen' }} value={form.address} onChange={set} />
          <Field field={{ key: 'name', label: 'Beschriftung', placeholder: 'Firmenkonto', hint: `Auf dem Knopf steht dann „Mit ${form.name.trim() || 'Firmenkonto'} anmelden“` }} value={form.name} onChange={set} />
          <Field field={{ key: 'scopes', label: 'Bereiche (Scopes)', full: true, hint: 'Normalerweise reicht openid profile email. Für Gruppen verlangen manche Dienste zusätzlich groups.' }} value={form.scopes} onChange={set} />
        </div>
        {resultIn(0)}
      </SetCard>
      <SetCard title="Wer darf hinein?" nav="Zugang" actions={foot(1)}
        description="Ein bestehendes Nexus-Konto wird nie über Namen oder E-Mail-Adresse zugeordnet. Wem es gehört, verbindet es selbst unter Sicherheit.">
        <div className="set-rows">
          <ToggleRow title="Neue Konten anlegen" description="Wer sich zum ersten Mal so anmeldet, bekommt ein eigenes Nexus-Konto. Ohne Gruppe hat es noch keine Rechte." value={form.create} onChange={(v) => set('create', v)} />
          <ToggleRow title="Nur mit passender Gruppe" description="Wer beim Dienst in keiner der Gruppen unten ist, wird abgewiesen." value={form.onlyMapped} onChange={(v) => set('onlyMapped', v)} />
          <ToggleRow title="Passwörter abschalten" description="Dann geht nur noch das Firmenkonto. Admins kommen weiterhin mit ihrem Passwort hinein, falls der Dienst ausfällt." value={form.onlySso} onChange={(v) => set('onlySso', v)} />
          <NumberRow title="Angemeldet bleiben" description="Danach fragt Nexus den Dienst erneut. Wer dort gesperrt wurde, ist spätestens dann auch hier draußen." value={form.days} onChange={(v) => set('days', v)} unit={form.days === 1 ? 'Tag' : 'Tage'} min={1} max={30} />
        </div>
        {resultIn(1)}
      </SetCard>
      <SetCard title="Gruppen zuordnen" nav="Gruppen" actions={foot(2)}
        description={<>Gruppen des Dienstes geben die Rechte einer Nexus-Gruppe. Die legst du unter <Link to="/settings/users">Benutzer</Link> an. Bei jeder Anmeldung wird das abgeglichen.</>}>
        {noGroups && <div className="error-box">Die Gruppen ließen sich nicht laden: {noGroups.message}</div>}
        {groups && !groups.length && !form.map.length ? <p className="muted">Es gibt noch keine Nexus-Gruppe.</p> : (
          <>
            {form.map.map((m, i) => (
              <div key={i} className="so-map">
                <input value={m.value} onChange={(e) => setMap(i, { value: e.target.value })} placeholder="Gruppe beim Dienst" aria-label="Gruppe beim Dienst" />
                <span aria-hidden="true">→</span>
                <select value={m.group || ''} onChange={(e) => setMap(i, { group: Number(e.target.value) })} aria-label="Nexus-Gruppe">
                  <option value="">Nexus-Gruppe wählen</option>
                  {(groups || []).map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
                </select>
                <button type="button" className="btn sm icon ghost" onClick={() => set('map', form.map.filter((_, n) => n !== i))} title="Entfernen" aria-label="Zuordnung entfernen"><Trash2 size={14} /></button>
              </div>
            ))}
            <div><button type="button" className="btn sm" onClick={() => set('map', [...form.map, { value: '', group: '' }])} disabled={!groups?.length}><Plus size={14} /> Zuordnung</button></div>
          </>
        )}
        <Field field={{ key: 'groupClaim', label: 'Feld mit den Gruppen', placeholder: 'groups', hint: 'Entra ID schickt statt der Namen die Objekt-IDs der Gruppen.' }} value={form.groupClaim} onChange={set} />
        {resultIn(2)}
      </SetCard>
    </>
  );
}
