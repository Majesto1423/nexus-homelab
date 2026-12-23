import { useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronRight, Copy, KeyRound, Mail, Trash2, UserPlus } from 'lucide-react';
import { api } from '../api.js';
import { currentUser, setUser } from '../access.js';
import { EXTRA_AREAS, MODULES, isDisabled } from '../modules.js';
import { dateTime, relative } from '../format.js';
import { Modal, Skeleton, copyText, toast, useBusy, useLoad } from './ui.jsx';

// Einstellungen → Benutzer (admins only): accounts, and for each of them what they may see and change

const AREAS = [...MODULES, ...EXTRA_AREAS];
const SECTIONS = [...new Set(MODULES.map((m) => m.section))];
const LEVELS = [['', 'Kein Zugriff'], ['view', 'Ansehen'], ['edit', 'Bearbeiten']];
// what a new account starts with: everything that is private to it, and the common planner
const START = Object.fromEntries(AREAS.filter((m) => !m.shared || m.id === 'planner').map((m) => [m.id, 'edit']));

// how far somebody is who has not signed in yet
const waiting = (u) => (!u.invited ? 'noch nie angemeldet' : u.invited > Date.now() ? `eingeladen, der Link gilt bis ${dateTime(u.invited)}` : 'Einladung abgelaufen');

function summary(u) {
  const list = AREAS.filter((m) => u.perms[m.id]);
  const edit = list.filter((m) => u.perms[m.id] === 'edit').length;
  const rights = u.admin ? 'Admin, darf alles' : !list.length ? 'Noch kein Zugriff' : `${edit} bearbeiten${list.length - edit ? `, ${list.length - edit} ansehen` : ''}`;
  return [u.email || 'keine E-Mail-Adresse', rights, !u.joined ? waiting(u) : u.last_seen ? `zuletzt aktiv ${relative(u.last_seen)}` : 'zurzeit nicht angemeldet'].join(' · ');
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
  const [v, setV] = useState(() => (user ? { username: user.username, email: user.email, admin: user.admin, perms: user.perms }
    : { username: '', email: '', invite: true, password: '', admin: false, perms: START }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = (patch) => setV((x) => ({ ...x, ...patch }));
  const save = async () => {
    setBusy(true); setError('');
    try {
      const r = user ? await api.put(`/api/users/${user.id}`, v) : await api.post('/api/users', { ...v, url: window.location.origin });
      onDone(r);
      if (!r.invitation) toast(user ? 'Gespeichert' : `Konto „${v.username.trim()}“ angelegt`);
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  };
  return (
    <Modal wide title={user ? user.username : 'Neuer Benutzer'} onClose={onClose}
      footer={<><div className="spacer" /><button type="button" className="btn" onClick={onClose}>Abbrechen</button>
        <button type="button" className="btn primary" onClick={save} disabled={busy || v.username.trim().length < 3 || (!user && (v.invite ? !v.email.trim() : v.password.length < 8))}>{busy ? 'Speichere…' : user ? 'Speichern' : v.invite ? 'Anlegen und einladen' : 'Anlegen'}</button></>}>
      <div className="stack">
        {error && <div className="error-box">{error}</div>}
        <div className="form-grid">
          <label className="field"><span>Benutzername</span><input value={v.username} onChange={(e) => set({ username: e.target.value })} autoComplete="off" autoFocus={!user} /></label>
          <label className="field"><span>E-Mail-Adresse</span><input type="email" value={v.email} onChange={(e) => set({ email: e.target.value })} autoComplete="off" placeholder="name@example.de" />
            <small className="hint">{user?.invited && v.email.trim() !== user.email ? 'Der Link an die bisherige Adresse gilt dann nicht mehr' : 'Für Meldungen und die Einladung'}</small></label>
        </div>
        {!user && (
          <div className="stack us-access">
            <span className="seg" role="group" aria-label="Zugang">
              {[[true, 'Per E-Mail einladen'], [false, 'Passwort festlegen']].map(([x, label]) => (
                <button key={label} type="button" className={v.invite === x ? 'on' : ''} aria-pressed={v.invite === x} onClick={() => set({ invite: x })}>{label}</button>
              ))}
            </span>
            {v.invite ? <p className="hint">Die E-Mail enthält einen Link zu {window.location.origin}. Darüber legt die Person ihr Passwort selbst fest. Der Link gilt 7 Tage und nur einmal.</p>
              : <label className="field"><span>Passwort</span><input type="password" value={v.password} onChange={(e) => set({ password: e.target.value })} autoComplete="new-password" /><small className="hint">Mindestens 8 Zeichen, kann unter Sicherheit geändert werden</small></label>}
          </div>
        )}
        <label className="check"><input type="checkbox" checked={v.admin} onChange={(e) => set({ admin: e.target.checked })} /> Admin: darf alles, auch Einstellungen, Zugangsdaten und Benutzer verwalten</label>
        {v.admin
          ? <p className="hint">Private Daten anderer Benutzer wie Tagebuch oder Finanzen sieht auch ein Admin in Nexus nicht. Im Backup und auf dem Server selbst sind sie aber enthalten.</p>
          : <Rights perms={v.perms} onChange={(perms) => set({ perms })} />}
      </div>
    </Modal>
  );
}

// the invitation could not be sent: the account is there, so the link can be passed on another way
function LinkDialog({ invitation, onClose }) {
  return (
    <Modal title={`Einladung für ${invitation.username}`} onClose={onClose} asks={false} footer={<><div className="spacer" /><button type="button" className="btn primary" onClick={onClose}>Fertig</button></>}>
      <div className="stack">
        <div className="error-box">Die E-Mail an {invitation.email} ging nicht raus. {invitation.error}</div>
        <p>Das Konto ist angelegt. Du kannst den Link selbst weitergeben, er gilt bis {dateTime(invitation.expires)} und nur einmal. Wer ihn hat, legt das Passwort fest.</p>
        <div className="row" style={{ gap: 6, flexWrap: 'nowrap' }}>
          <input className="mono" readOnly value={invitation.link} aria-label="Einladungslink" onFocus={(e) => e.target.select()} style={{ flex: 1, minWidth: 0 }} />
          <button type="button" className="btn" onClick={() => copyText(invitation.link, 'Link kopiert')}><Copy size={15} /> Kopieren</button>
        </div>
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

// onOwnMail: the own address was changed here, Einstellungen → E-Mail shows the same one
export default function UserSettings({ SetCard, onOwnMail }) {
  const { data: users, error, reload, setData: setUsers } = useLoad('users', (signal) => api.get('/api/users', signal).then((r) => r.users));
  const [dialog, setDialog] = useState(null); // { kind, user } or { kind: 'link', invitation }
  const [busy, once] = useBusy();
  const close = () => setDialog(null);
  const done = (r) => {
    setUsers(r.users);
    if (r.invitation?.error) setDialog({ kind: 'link', invitation: r.invitation });
    else close();
    if (r.invitation && !r.invitation.error) toast(`Einladung an ${r.invitation.email} verschickt`);
    // own name or rights changed
    const me = r.users.find((u) => u.me);
    if (me) setUser({ ...currentUser(), username: me.username, admin: me.admin, perms: me.perms });
    if (me && me.email !== users.find((u) => u.me)?.email) onOwnMail(me.email);
  };
  const invite = once(async (u) => {
    if (!u.email) { setDialog({ kind: 'edit', user: u }); toast('Trage zuerst eine E-Mail-Adresse ein', true); return; }
    try { done(await api.post(`/api/users/${u.id}/invite`, { url: window.location.origin })); } catch (e) { toast(e.message, true); }
  });
  const shared = useMemo(() => AREAS.filter((m) => m.shared).map((m) => m.label).join(', '), []);

  return (
    <>
      <SetCard title="Konten" description="Jeder meldet sich mit einem eigenen Konto an. Was jemand sehen und ändern darf, stellst du pro Modul ein. An die E-Mail-Adresse gehen seine Meldungen, jeder kann seine eigene auch selbst unter E-Mail ändern."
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
                    {!u.joined && <button type="button" className="btn sm icon" title={u.invited ? 'Neue Einladung schicken' : 'Per E-Mail einladen'} aria-label={`${u.username} per E-Mail einladen`} disabled={busy} onClick={() => invite(u)}><Mail size={14} /></button>}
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
          {dialog?.kind === 'link' && <LinkDialog invitation={dialog.invitation} onClose={close} />}
          {dialog?.kind === 'reset' && <ResetDialog user={dialog.user} onDone={done} onClose={close} />}
          {dialog?.kind === 'delete' && <DeleteDialog user={dialog.user} onDone={done} onClose={close} />}
        </>,
        document.body,
      )}
    </>
  );
}
