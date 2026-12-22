import { useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronRight, KeyRound, Trash2, UserPlus } from 'lucide-react';
import { api } from '../api.js';
import { currentUser, setUser } from '../access.js';
import { EXTRA_AREAS, MODULES, isDisabled } from '../modules.js';
import { relative } from '../format.js';
import { Modal, Skeleton, toast, useBusy, useLoad } from './ui.jsx';

// Einstellungen → Benutzer (admins only): accounts, and for each of them what they may see and change

const AREAS = [...MODULES, ...EXTRA_AREAS];
const SECTIONS = [...new Set(MODULES.map((m) => m.section))];
const LEVELS = [['', 'Kein Zugriff'], ['view', 'Ansehen'], ['edit', 'Bearbeiten']];
// what a new account starts with: everything that is private to it, and the common planner
const START = Object.fromEntries(AREAS.filter((m) => !m.shared || m.id === 'planner').map((m) => [m.id, 'edit']));

function summary(u) {
  const list = AREAS.filter((m) => u.perms[m.id]);
  const edit = list.filter((m) => u.perms[m.id] === 'edit').length;
  const rights = u.admin ? 'Admin, darf alles' : !list.length ? 'Noch kein Zugriff' : `${edit} bearbeiten${list.length - edit ? `, ${list.length - edit} ansehen` : ''}`;
  return [rights, u.last_seen ? `zuletzt aktiv ${relative(u.last_seen)}` : 'zurzeit nicht angemeldet'].join(' · ');
}

function Rights({ perms, onChange }) {
  const all = (level) => onChange(level ? Object.fromEntries(AREAS.map((m) => [m.id, level])) : {});
  return (
    <div className="us-rights">
      <div className="us-rights-head">
        <strong>Rechte</strong>
        <span className="spacer" />
        <span className="faint">Alle:</span>
        {LEVELS.map(([v, label]) => <button key={v} type="button" className="btn sm ghost" onClick={() => all(v)}>{label}</button>)}
      </div>
      {SECTIONS.map((section) => (
        <fieldset key={section}>
          <legend>{section}</legend>
          {AREAS.filter((m) => m.section === section).map((m) => (
            <div key={m.id} className="us-right">
              <m.icon size={15} className="faint" />
              <span className="us-right-name">
                {m.label}
                <small>{isDisabled(m.id) ? 'Modul ist ausgeschaltet' : m.id === 'photos' ? 'Fotos des verbundenen Immich-Kontos' : m.id === 'files' ? 'Eigene Dateien und der Ordner „Gemeinsam“' : m.shared ? 'Für alle gleich' : 'Eigene Daten'}</small>
              </span>
              <span className="seg" role="group" aria-label={m.label}>
                {LEVELS.map(([v, label]) => (
                  <button key={v} type="button" className={(perms[m.id] || '') === v ? 'on' : ''} aria-pressed={(perms[m.id] || '') === v}
                    onClick={() => { const next = { ...perms }; if (v) next[m.id] = v; else delete next[m.id]; onChange(next); }}>{label}</button>
                ))}
              </span>
            </div>
          ))}
        </fieldset>
      ))}
    </div>
  );
}

function UserDialog({ user, onDone, onClose }) {
  const [v, setV] = useState(() => (user ? { username: user.username, admin: user.admin, perms: user.perms } : { username: '', password: '', admin: false, perms: START }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = (patch) => setV((x) => ({ ...x, ...patch }));
  const save = async () => {
    setBusy(true); setError('');
    try {
      onDone(user ? await api.put(`/api/users/${user.id}`, v) : await api.post('/api/users', v));
      toast(user ? 'Gespeichert' : `Konto „${v.username.trim()}“ angelegt`);
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  };
  return (
    <Modal wide title={user ? user.username : 'Neuer Benutzer'} onClose={onClose}
      footer={<><div className="spacer" /><button type="button" className="btn" onClick={onClose}>Abbrechen</button>
        <button type="button" className="btn primary" onClick={save} disabled={busy || v.username.trim().length < 3 || (!user && v.password.length < 8)}>{busy ? 'Speichere…' : user ? 'Speichern' : 'Anlegen'}</button></>}>
      <div className="stack">
        {error && <div className="error-box">{error}</div>}
        <div className="form-grid">
          <label className="field"><span>Benutzername</span><input value={v.username} onChange={(e) => set({ username: e.target.value })} autoComplete="off" autoFocus={!user} /></label>
          {!user && <label className="field"><span>Passwort</span><input type="password" value={v.password} onChange={(e) => set({ password: e.target.value })} autoComplete="new-password" /><small className="hint">Mindestens 8 Zeichen, kann unter Sicherheit geändert werden</small></label>}
        </div>
        <label className="check"><input type="checkbox" checked={v.admin} onChange={(e) => set({ admin: e.target.checked })} /> Admin: darf alles, auch Einstellungen, Zugangsdaten und Benutzer verwalten</label>
        {v.admin
          ? <p className="hint">Private Daten anderer Benutzer wie Tagebuch oder Finanzen sieht auch ein Admin in Nexus nicht. Im Backup und auf dem Server selbst sind sie aber enthalten.</p>
          : <Rights perms={v.perms} onChange={(perms) => set({ perms })} />}
      </div>
    </Modal>
  );
}

function ResetDialog({ user, onDone, onClose }) {
  const [password, setPassword] = useState('');
  const [twofactor, setTwofactor] = useState(false);
  const [error, setError] = useState('');
  const [busy, once] = useBusy();
  const save = once(async () => {
    setError('');
    try { onDone(await api.post(`/api/users/${user.id}/reset`, { password, twofactor })); toast('Zugang zurückgesetzt'); } catch (e) { setError(e.message); }
  });
  return (
    <Modal title={`Zugang von ${user.username}`} onClose={onClose}
      footer={<><div className="spacer" /><button type="button" className="btn" onClick={onClose}>Abbrechen</button><button type="button" className="btn primary" onClick={save} disabled={busy || (!password && !twofactor) || (password && password.length < 8)}>Zurücksetzen</button></>}>
      <div className="stack">
        {error && <div className="error-box">{error}</div>}
        <label className="field"><span>Neues Passwort</span><input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" autoFocus /><small className="hint">Mindestens 8 Zeichen.{user.twofactor && ' Leer lassen, wenn es bleiben soll.'}</small></label>
        {user.twofactor && <label className="check"><input type="checkbox" checked={twofactor} onChange={(e) => setTwofactor(e.target.checked)} /> Zwei-Faktor-Anmeldung ausschalten</label>}
        <p className="hint">Alle Geräte von {user.username} werden dabei abgemeldet.</p>
      </div>
    </Modal>
  );
}

function DeleteDialog({ user, onDone, onClose }) {
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [busy, once] = useBusy();
  const remove = once(async () => {
    try { onDone(await api.del(`/api/users/${user.id}`, { username: name })); toast('Konto gelöscht'); } catch (e) { setError(e.message); }
  });
  return (
    <Modal title={`${user.username} löschen`} onClose={onClose} asks={false}
      footer={<><div className="spacer" /><button type="button" className="btn" onClick={onClose}>Abbrechen</button><button type="button" className="btn danger" onClick={remove} disabled={busy || name !== user.username}>Endgültig löschen</button></>}>
      <div className="stack">
        {error && <div className="error-box">{error}</div>}
        <p>Mit dem Konto werden alle privaten Daten gelöscht: Tagebuch, Finanzen, Reisen, Dateien, Briefe und alles Weitere. Das lässt sich nicht rückgängig machen. Gemeinsame Aufgaben, Termine und Homelab-Einträge bleiben.</p>
        <label className="field"><span>Zum Bestätigen „{user.username}“ eintippen</span><input value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" autoFocus /></label>
      </div>
    </Modal>
  );
}

export default function UserSettings({ SetCard }) {
  const { data: users, error, reload, setData: setUsers } = useLoad('users', (signal) => api.get('/api/users', signal).then((r) => r.users));
  const [dialog, setDialog] = useState(null); // { kind, user }
  const close = () => setDialog(null);
  const done = (r) => {
    setUsers(r.users);
    close();
    // own name or rights changed
    const me = r.users.find((u) => u.me);
    if (me) setUser({ ...currentUser(), username: me.username, admin: me.admin, perms: me.perms });
  };
  const shared = useMemo(() => AREAS.filter((m) => m.shared).map((m) => m.label).join(', '), []);

  return (
    <>
      <SetCard title="Konten" description="Jeder meldet sich mit einem eigenen Konto an. Was jemand sehen und ändern darf, stellst du pro Modul ein."
        actions={<><div className="spacer" /><button type="button" className="btn primary" onClick={() => setDialog({ kind: 'edit' })}><UserPlus size={15} /> Benutzer anlegen</button></>}>
        {!users ? <Skeleton error={error} onRetry={reload} /> : (
          <div className="set-rows">
            {users.map((u) => (
              <div key={u.id} className="set-row us-row">
                <button type="button" className="us-main" onClick={() => setDialog({ kind: 'edit', user: u })}>
                  <span className="set-row-text"><strong>{u.username}{u.me && <span className="faint"> (du)</span>}</strong><small>{summary(u)}</small></span>
                  <ChevronRight size={16} className="faint" />
                </button>
                {!u.me && (
                  <span className="btn-group">
                    <button type="button" className="btn sm icon" title="Passwort zurücksetzen" aria-label={`Passwort von ${u.username} zurücksetzen`} onClick={() => setDialog({ kind: 'reset', user: u })}><KeyRound size={14} /></button>
                    <button type="button" className="btn sm icon danger" title="Löschen" aria-label={`${u.username} löschen`} onClick={() => setDialog({ kind: 'delete', user: u })}><Trash2 size={14} /></button>
                  </span>
                )}
              </div>
            ))}
          </div>
        )}
      </SetCard>
      <SetCard title="Was ist getrennt?" nav="Getrennt">
        <div className="set-rows">
          <div className="set-row"><span className="set-row-text"><strong>Für alle gleich</strong><small>{shared}. Aufgaben im Planer kann man auf „Nur für mich sichtbar“ stellen.</small></span></div>
          <div className="set-row"><span className="set-row-text"><strong>Für jeden eigen</strong><small>{AREAS.filter((m) => !m.shared && m.id !== 'files').map((m) => m.label).join(', ')}, dazu Dashboard, Design, Notizen und Meldungen</small></span></div>
          <div className="set-row"><span className="set-row-text"><strong>Dateien</strong><small>Jeder hat eigene Dateien. Der Ordner „Gemeinsam“ ist für alle da, die Dateien nutzen dürfen.</small></span></div>
        </div>
      </SetCard>
      {/* outside the settings column: it is a size container, and older browsers lay a dialog inside one over the column only */}
      {createPortal(
        <>
          {dialog?.kind === 'edit' && <UserDialog user={dialog.user} onDone={done} onClose={close} />}
          {dialog?.kind === 'reset' && <ResetDialog user={dialog.user} onDone={done} onClose={close} />}
          {dialog?.kind === 'delete' && <DeleteDialog user={dialog.user} onDone={done} onClose={close} />}
        </>,
        document.body,
      )}
    </>
  );
}
