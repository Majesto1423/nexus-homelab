import { useState } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { ChevronRight, Plus, Send, Trash2 } from 'lucide-react';
import { api } from '../api.js';
import { counted } from '../format.js';
import PickList from './PickList.jsx';
import { SetCard } from './settingsUi.jsx';
import { Modal, Skeleton, toast, useBusy, useLoad } from './ui.jsx';

const same = (a, b) => a.length === b.length && a.every((x) => b.includes(x));

/** how a message about a device of the group gets to this person, or why not */
function reach(p, muted) {
  if (muted) return { sub: 'hat die Gruppe bei sich ausgeschaltet', warn: true };
  if (p.off) return { sub: 'hat Meldungen zu Geräten bei sich ausgeschaltet', warn: true };
  if (!p.push && !p.mail) return { sub: 'kein Push und keine E-Mail-Adresse, bekommt nichts', warn: true };
  const way = [p.push && 'per Push', p.mail && `per E-Mail an ${p.mail}`].filter(Boolean).join(' und ');
  return { sub: p.all ? `bekommt Meldungen zu allen Geräten, ${way}` : way };
}

function GroupDialog({ group, onDone, onClose }) {
  const { data, error: missing, reload } = useLoad('members', (signal) => Promise.all([api.get('/api/notify-groups/people', signal), api.get('/api/net-devices', signal)])
    .then(([r, devices]) => ({ ...r, devices })));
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
          {group && <button type="button" className="btn ghost" onClick={test} disabled={busy || dirty} title={dirty ? 'Erst speichern' : 'Beispiel an alle in der Gruppe schicken'}><Send size={15} /> Test</button>}
          <div className="spacer" />
          <button type="button" className="btn" onClick={onClose}>Abbrechen</button>
          <button type="button" className="btn primary" onClick={save} disabled={busy || !data || !v.name.trim() || !dirty}>Speichern</button>
        </>
      )}>
      <div className="stack">
        {error && <div className="error-box">{error}</div>}
        {tested && (
          <div className={tested.failed.length ? 'error-box' : 'ok-box'}>
            {tested.sent.length > 0 && <div>Testnachricht verschickt an {tested.sent.join(', ')}.</div>}
            {tested.failed.map((f) => <div key={f.name}>{f.name}: {f.error}</div>)}
          </div>
        )}
        <label className="field"><span>Name</span><input value={v.name} onChange={(e) => set({ name: e.target.value })} maxLength={60} placeholder="Büro" autoFocus={!group} /></label>
        {!data ? <Skeleton error={missing} onRetry={reload} /> : (
          <>
            {!data.mail && <div className="info-box">Es ist noch kein Mailserver eingerichtet. Ohne ihn erreicht Nexus nur, wer Push eingeschaltet hat. <Link to="/settings/email">Einrichten</Link></div>}
            <PickList label="Benutzer" items={data.people.map((p) => ({ id: p.id, label: p.name, ...reach(p, group?.muted.includes(p.id)) }))}
              chosen={v.users} onChange={(users) => set({ users })} />
            <PickList label="Geräte" items={data.devices.map((d) => ({ id: d.id, label: d.hostname, sub: [d.kind, d.ip, d.location].filter(Boolean).join(' · ') }))}
              chosen={v.devices} onChange={(devices) => set({ devices })} empty="Noch keine Netzwerkgeräte erfasst." />
          </>
        )}
      </div>
    </Modal>
  );
}

export default function NotifyGroups({ onChange }) {
  const { data: groups, error, reload, setData } = useLoad('notify-groups', (signal) => api.get('/api/notify-groups', signal));
  const [open, setOpen] = useState(null);
  const done = (list) => { setData(list); setOpen(null); onChange(); };
  const about = (g) => [
    g.users.length ? counted(g.users.length, 'Benutzer', 'Benutzer') : 'noch kein Benutzer', g.muted.length && `bei ${g.muted.length} davon aus`,
    g.devices.length ? counted(g.devices.length, 'Gerät', 'Geräte') : 'noch kein Gerät',
  ].filter(Boolean).join(' · ');
  return (
    <SetCard title="Benachrichtigungsgruppen" nav="Gruppen"
      description="Wer in einer Gruppe ist, bekommt Meldungen zu ihren Netzwerkgeräten, auch ohne Recht für das Netzwerk. Jeder kann eine Gruppe bei sich ausschalten. Wer weder E-Mail noch Push eingeschaltet hat, bekommt sie per E-Mail. Geräte fügst du hier hinzu oder unter Netzwerk, dort auch mehrere auf einmal."
      actions={<><div className="spacer" /><button type="button" className="btn primary" onClick={() => setOpen({})}><Plus size={15} /> Gruppe anlegen</button></>}>
      {!groups ? <Skeleton error={error} onRetry={reload} /> : !groups.length ? <p className="hint">Noch keine Gruppe angelegt.</p> : (
        <div className="set-rows">
          {groups.map((g) => (
            <div key={g.id} className="set-row us-row">
              <button type="button" className="us-main" onClick={() => setOpen(g)}>
                <span className="set-row-text"><strong>{g.name}</strong><small className={g.users.length > g.muted.length && g.devices.length ? '' : 'warn-text'}>{about(g)}</small></span>
                <ChevronRight size={16} className="faint" />
              </button>
            </div>
          ))}
        </div>
      )}
      {/* outside the settings column, see UserSettings.jsx */}
      {open && createPortal(<GroupDialog group={open.id ? open : null} onDone={done} onClose={() => setOpen(null)} />, document.body)}
    </SetCard>
  );
}
