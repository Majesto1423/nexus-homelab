import { useState } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { ChevronRight, Plus, Search, Send, Trash2 } from 'lucide-react';
import { api } from '../api.js';
import { counted } from '../format.js';
import { Modal, Skeleton, toast, useBusy, useLoad } from './ui.jsx';

// Einstellungen → Meldungen → Gruppen (admins only): the people of a group get the messages about its devices by mail.
// Devices can also be put into a group under Netzwerk, one by one or several at once.

// a list to tick, with a search field once it gets long
function PickList({ label, items, chosen, onChange, empty }) {
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();
  const shown = items.filter((x) => !q || `${x.label} ${x.sub || ''}`.toLowerCase().includes(q));
  const set = new Set(chosen);
  const all = shown.length > 0 && shown.every((x) => set.has(x.id));
  const toggle = (id) => onChange(set.has(id) ? chosen.filter((x) => x !== id) : [...chosen, id]);
  const toggleAll = () => {
    const ids = new Set(shown.map((x) => x.id));
    onChange(all ? chosen.filter((id) => !ids.has(id)) : [...new Set([...chosen, ...ids])]);
  };
  return (
    <fieldset className="ng-pick">
      <legend>{label} <span className="faint">{chosen.length} von {items.length}</span></legend>
      {!items.length ? <p className="hint">{empty}</p> : (
        <>
          {items.length > 8 && (
            <div className="ng-tools">
              <div className="search"><Search size={15} /><input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Suchen" aria-label={`${label} suchen`} /></div>
              <button type="button" className="btn sm ghost" onClick={toggleAll} disabled={!shown.length}>{all ? 'Alle abwählen' : 'Alle auswählen'}</button>
            </div>
          )}
          <div className="ng-list">
            {shown.map((x) => (
              <label key={x.id} className="ng-item">
                <input type="checkbox" checked={set.has(x.id)} onChange={() => toggle(x.id)} />
                <span><strong>{x.label}</strong>{x.sub && <small className={x.warn ? 'warn-text' : ''}>{x.sub}</small>}</span>
              </label>
            ))}
            {!shown.length && <p className="hint">Nichts gefunden.</p>}
          </div>
        </>
      )}
    </fieldset>
  );
}

const same = (a, b) => a.length === b.length && a.every((x) => b.includes(x));

function GroupDialog({ group, onDone, onClose }) {
  const { data, error: missing, reload } = useLoad('members', (signal) => Promise.all([api.get('/api/users', signal), api.get('/api/net-devices', signal)])
    .then(([u, devices]) => ({ users: u.users, mail: u.mail, devices })));
  const [v, setV] = useState(() => ({ name: group?.name || '', users: group?.users || [], devices: group?.devices || [] }));
  const [error, setError] = useState('');
  const [tested, setTested] = useState(null);
  const [busy, once] = useBusy();
  const set = (patch) => { setV((x) => ({ ...x, ...patch })); setTested(null); };

  // only what was changed here: somebody may put devices into the group under Netzwerk at the same time
  const changes = group ? Object.fromEntries([
    v.name.trim() !== group.name && ['name', v.name], !same(v.users, group.users) && ['users', v.users], !same(v.devices, group.devices) && ['devices', v.devices],
  ].filter(Boolean)) : v;
  const dirty = !group || Object.keys(changes).length > 0;

  const save = once(async () => {
    setError('');
    try {
      onDone((group ? await api.put(`/api/notify-groups/${group.id}`, changes) : await api.post('/api/notify-groups', changes)).groups);
      toast('Gespeichert');
    } catch (e) { setError(e.message); }
  });
  const remove = once(async () => {
    if (!window.confirm(`Gruppe „${group.name}“ löschen? Benutzer und Geräte bleiben.`)) return;
    try { onDone((await api.del(`/api/notify-groups/${group.id}`)).groups); toast('Gruppe gelöscht'); } catch (e) { setError(e.message); }
  });
  const test = once(async () => {
    setError(''); setTested(null);
    try { setTested(await api.post(`/api/notify-groups/${group.id}/test`)); } catch (e) { setError(e.message); }
  });

  return (
    <Modal wide title={group ? group.name : 'Neue Gruppe'} onClose={onClose}
      footer={(
        <>
          {group && <button type="button" className="btn danger" onClick={remove} disabled={busy}><Trash2 size={15} /> Löschen</button>}
          {group && <button type="button" className="btn ghost" onClick={test} disabled={busy || dirty} title={dirty ? 'Erst speichern' : 'Beispiel an alle in der Gruppe schicken'}><Send size={15} /> Testmail</button>}
          <div className="spacer" />
          <button type="button" className="btn" onClick={onClose}>Abbrechen</button>
          <button type="button" className="btn primary" onClick={save} disabled={busy || !data || !v.name.trim() || !dirty}>Speichern</button>
        </>
      )}>
      <div className="stack">
        {error && <div className="error-box">{error}</div>}
        {tested && (
          <div className={tested.failed.length ? 'error-box' : 'ok-box'}>
            {tested.sent.length > 0 && <div>Testmail verschickt an {tested.sent.join(', ')}.</div>}
            {tested.failed.map((f) => <div key={f.name}>{f.name}: {f.error}</div>)}
          </div>
        )}
        <label className="field"><span>Name</span><input value={v.name} onChange={(e) => set({ name: e.target.value })} maxLength={60} placeholder="Büro" autoFocus={!group} /></label>
        {!data ? <Skeleton error={missing} onRetry={reload} /> : (
          <>
            {!data.mail && <div className="info-box">Es ist noch kein Mailserver eingerichtet. Ohne ihn kommt nichts an. <Link to="/settings/email">Einrichten</Link></div>}
            <PickList label="Benutzer" items={data.users.map((u) => ({ id: u.id, label: u.username, sub: u.email || 'keine E-Mail-Adresse, bekommt nichts', warn: !u.email }))}
              chosen={v.users} onChange={(users) => set({ users })} />
            <PickList label="Geräte" items={data.devices.map((d) => ({ id: d.id, label: d.hostname, sub: [d.kind, d.ip, d.location].filter(Boolean).join(' · ') }))}
              chosen={v.devices} onChange={(devices) => set({ devices })} empty="Noch keine Netzwerkgeräte erfasst." />
          </>
        )}
      </div>
    </Modal>
  );
}

export default function NotifyGroups({ SetCard }) {
  const { data: groups, error, reload, setData } = useLoad('notify-groups', (signal) => api.get('/api/notify-groups', signal));
  const [open, setOpen] = useState(null); // {} for a new group
  const done = (list) => { setData(list); setOpen(null); };
  const about = (g) => [g.users.length ? counted(g.users.length, 'Benutzer', 'Benutzer') : 'noch kein Benutzer', g.devices.length ? counted(g.devices.length, 'Gerät', 'Geräte') : 'noch kein Gerät'].join(' · ');
  return (
    <SetCard title="Benachrichtigungsgruppen" nav="Gruppen"
      description="Wer in einer Gruppe ist, bekommt Meldungen zu ihren Netzwerkgeräten per E-Mail, auch ohne Adminrechte. Admins bekommen weiterhin alle Meldungen über ihre eigenen Kanäle. Geräte fügst du hier hinzu oder unter Netzwerk, dort auch mehrere auf einmal."
      actions={<><div className="spacer" /><button type="button" className="btn primary" onClick={() => setOpen({})}><Plus size={15} /> Gruppe anlegen</button></>}>
      {!groups ? <Skeleton error={error} onRetry={reload} /> : !groups.length ? <p className="hint">Noch keine Gruppe angelegt.</p> : (
        <div className="set-rows">
          {groups.map((g) => (
            <div key={g.id} className="set-row us-row">
              <button type="button" className="us-main" onClick={() => setOpen(g)}>
                <span className="set-row-text"><strong>{g.name}</strong><small className={g.users.length && g.devices.length ? '' : 'warn-text'}>{about(g)}</small></span>
                <ChevronRight size={16} className="faint" />
              </button>
            </div>
          ))}
        </div>
      )}
      {/* outside the settings column, like the dialogs in UserSettings.jsx */}
      {open && createPortal(<GroupDialog group={open.id ? open : null} onDone={done} onClose={() => setOpen(null)} />, document.body)}
    </SetCard>
  );
}
