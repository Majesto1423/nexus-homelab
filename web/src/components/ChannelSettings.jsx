import { useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, ChevronRight, Code, Plus, Send, Trash2 } from 'lucide-react';
import { api } from '../api.js';
import { counted, relative } from '../format.js';
import { moduleOn } from '../modules.js';
import { DEVICES, HOMELAB, offered } from './AlertSettings.jsx';
import PickList from './PickList.jsx';
import { Guide, Result, SetCard, secretPh } from './settingsUi.jsx';
import { Field, Modal, Skeleton, toast, useBusy, useLoad } from './ui.jsx';

const TYPES = { teams: 'Microsoft Teams', slack: 'Slack', json: 'Anderes Programm (Webhook)' };
const kindsNow = () => [
  ...offered(HOMELAB).map(([id, label, sub]) => ({ id, label, sub: id === 'loans' ? `${sub}. Die Meldung nennt die Person` : sub })),
  ...(moduleOn('network') ? DEVICES.map(([id, label, sub]) => ({ id, label: `Netzwerkgeräte: ${label}`, sub })) : []),
  { id: 'loginAlerts', label: 'Anmeldungen', sub: 'Bei allen Konten, mit Benutzername und IP-Adresse. Das kann dann jeder im Kanal lesen' },
  { id: 'ownBackup', label: 'Backup von Nexus', sub: 'Fehlgeschlagen / läuft wieder' },
];
const USUAL = ['serviceDown', 'certs', 'proxmoxDown', 'guestDown', 'storageFull', 'backupAlerts', 'diskHealth', 'wanDown', 'deviceDown', 'ownBackup'];
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function typeOf(address) {
  let host = '';
  try { host = new URL(address.trim()).hostname; } catch { return null; }
  if (/(^|\.)slack\.com$/.test(host)) return 'slack';
  return /\.(logic\.azure\.com|powerplatform\.com|office\.com)$/.test(host) ? 'teams' : null;
}

const EXAMPLE = `{
  "id": "0d4c1f0e-…",
  "app": "Nexus",
  "event": "deviceDown",
  "level": "error",
  "source": "Netzwerk",
  "title": "Fehler · Netzwerk",
  "message": "\\"switch-1\\" ist nicht erreichbar",
  "time": "2026-12-29T09:15:00.000Z",
  "devices": [
    { "id": 3, "name": "switch-1", "ip": "10.0.0.2", "groups": ["Büro"] }
  ]
}`;

function Help({ type }) {
  if (type === 'teams') {
    return (
      <Guide>
        <li>Klick in Teams neben dem Kanal auf „…“ und dann auf „Workflows“.</li>
        <li>Such nach „Webhook“ und nimm die Vorlage, die Webhook-Warnungen an einen Kanal sendet (englisch „Send webhook alerts to a channel“). Die Varianten für bestimmte Personen oder nur für deine Organisation gehen nicht, weil sich Nexus dort nicht anmelden kann.</li>
        <li>Wähl Team und Kanal, speichere und füge die angezeigte Adresse hier ein.</li>
        <li>Der Workflow gehört der Person, die ihn anlegt. Trag in Power Automate eine zweite als Besitzer ein, sonst kann er ausfallen, wenn die erste die Firma verlässt.</li>
      </Guide>
    );
  }
  if (type === 'slack') {
    return (
      <Guide>
        <li><span>Öffne <a href="https://api.slack.com/apps" target="_blank" rel="noopener noreferrer">api.slack.com/apps</a>, leg mit „Create New App“ eine App an und wähl deinen Workspace.</span></li>
        <li>Schalte in der App unter „Incoming Webhooks“ den Schalter „Activate Incoming Webhooks“ ein.</li>
        <li>Such mit „Add New Webhook to Workspace“ den Kanal aus und füge die neue Adresse hier ein. In einem privaten Kanal musst du dafür selbst Mitglied sein.</li>
      </Guide>
    );
  }
  return (
    <details className="set-guide">
      <summary><Code size={15} /><span>Was Nexus schickt</span><ChevronDown size={16} className="set-guide-chev" /></summary>
      <div className="ch-example">
        <p>Jede Meldung einzeln als JSON per POST. „level“ ist error, warning oder ok, beim Testen test. Antwortet das Programm nicht, versucht Nexus es rund 50 Minuten lang wieder, dann mit derselben „id“.</p>
        <pre tabIndex={0} aria-label="Beispiel">{EXAMPLE}</pre>
      </div>
    </details>
  );
}

function ChannelDialog({ channel, onDone, onChange, onClose }) {
  const { data: groups, error: missing, reload } = useLoad('notify-groups', (signal) => api.get('/api/notify-groups', signal));
  const [v, setV] = useState(() => ({
    type: channel?.type || 'teams', name: channel?.name || '', address: '', token: '', kinds: channel?.kinds || USUAL,
    devices: channel?.devices || 'all', groups: channel?.groups || [], paused: channel?.paused || false,
  }));
  const [result, setResult] = useState(null);
  const [busy, once] = useBusy();
  const set = (key, value) => { setV((x) => ({ ...x, [key]: value })); setResult(null); };
  const setAddress = (_, address) => { setV((x) => ({ ...x, address, type: typeOf(address) || x.type })); setResult(null); };

  const all = kindsNow();
  const shown = v.kinds.filter((k) => all.some((x) => x.id === k));
  // the choice for a module that is switched off stays as it is
  const pick = (kinds) => set('kinds', [...v.kinds.filter((k) => !shown.includes(k)), ...kinds]);
  const devices = moduleOn('network') && DEVICES.some(([k]) => v.kinds.includes(k));

  const changes = Object.fromEntries(Object.entries(v).filter(([k, x]) => (k === 'address' || k === 'token' ? x.trim() : !channel || !same(x, channel[k]))));
  const dirty = Object.keys(changes).length > 0;
  const ready = Boolean(v.address.trim() || channel);

  const save = once(async () => {
    setResult(null);
    try {
      onDone((channel ? await api.put(`/api/settings/channels/${channel.id}`, changes) : await api.post('/api/settings/channels', changes)).channels);
      toast('Gespeichert');
    } catch (e) { setResult({ text: e.message }); }
  });
  const remove = once(async () => {
    if (!window.confirm(`Kanal „${channel.name}“ löschen? Nexus schickt dann nichts mehr dorthin.`)) return;
    try { onDone((await api.del(`/api/settings/channels/${channel.id}`)).channels); toast('Kanal gelöscht'); } catch (e) { setResult({ text: e.message }); }
  });
  const test = once(async () => {
    setResult(null);
    try {
      const { channels } = await api.post('/api/settings/channels/test', { ...changes, id: channel?.id });
      onChange(channels);
      setResult({ ok: true, text: v.type === 'json' ? 'Die Testnachricht ist angekommen.' : `Die Testnachricht ist bei ${TYPES[v.type]} angekommen. Schau nach, ob sie auch im Kanal steht.` });
    } catch (e) { setResult({ text: e.message }); }
  });

  return (
    <Modal wide title={channel ? channel.name : 'Neuer Kanal'} onClose={onClose}
      footer={(
        <>
          {channel && <button type="button" className="btn danger" onClick={remove} disabled={busy}><Trash2 size={15} /> Löschen</button>}
          <button type="button" className="btn ghost" onClick={test} disabled={busy || !ready} title={ready ? 'Testnachricht in den Kanal schicken' : 'Erst die Adresse eintragen'}><Send size={15} /> Test</button>
          <div className="spacer" />
          <button type="button" className="btn" onClick={onClose}>Abbrechen</button>
          <button type="button" className="btn primary" onClick={save} disabled={busy || !ready || !v.name.trim() || !dirty}>Speichern</button>
        </>
      )}>
      <div className="stack">
        <Result value={result} />
        {!result && channel?.error && <div className="error-box">Zuletzt fehlgeschlagen ({relative(channel.failedAt)}): {channel.error}</div>}
        <div className="form-grid ch-form">
          <Field field={{ key: 'type', label: 'Wohin', type: 'select', options: Object.entries(TYPES) }} value={v.type} onChange={set} />
          <Field field={{ key: 'name', label: 'Name', placeholder: 'IT-Störungen' }} value={v.name} onChange={set} />
          <Field field={{
            key: 'address', label: 'Adresse des Webhooks', full: true, placeholder: channel ? secretPh(true).replace(')', `, ${channel.host})`) : 'https://…',
            hint: 'Wer sie kennt, kann in den Kanal schreiben. Nexus zeigt sie deshalb nach dem Speichern nicht mehr an.',
          }} value={v.address} onChange={setAddress} />
          {v.type === 'json' && <Field field={{ key: 'token', label: 'Schlüssel (optional)', type: 'password', full: true, placeholder: secretPh(channel?.hasToken), hint: 'Nexus schickt ihn als „Authorization: Bearer …“ mit.' }} value={v.token} onChange={set} />}
        </div>
        <Help type={v.type} />
        <PickList label="Was gemeldet wird" items={all} chosen={shown} onChange={pick} />
        {devices && (
          <>
            <Field field={{ key: 'devices', label: 'Netzwerkgeräte', type: 'select', options: [['all', 'Alle Geräte'], ['groups', 'Nur bestimmte Gruppen']] }} value={v.devices} onChange={set} />
            {v.devices === 'groups' && (!groups ? <Skeleton error={missing} onRetry={reload} /> : (
              <PickList label="Gruppen" items={groups.map((g) => ({ id: g.id, label: g.name, sub: counted(g.devices.length, 'Gerät', 'Geräte') }))} chosen={v.groups} onChange={(x) => set('groups', x)}
                empty="Es gibt noch keine Gruppe. Du legst sie unter Einstellungen → Meldungen an." />
            ))}
          </>
        )}
        {channel && <Field field={{ key: 'paused', label: 'Anhalten: Nexus schickt nichts, bis du das Häkchen wieder entfernst', type: 'checkbox' }} value={v.paused} onChange={set} />}
      </div>
    </Modal>
  );
}

function about(c) {
  const kinds = kindsNow().filter((k) => c.kinds.includes(k.id));
  const onlyDevices = kinds.length > 0 && kinds.every((k) => DEVICES.some(([id]) => id === k.id));
  if (c.paused) return { text: 'Angehalten' };
  if (c.error) return { warn: true, text: `Fehlgeschlagen ${relative(c.failedAt)}: ${c.error}` };
  if (!kinds.length) return { warn: true, text: 'Es ist keine Meldung ausgewählt' };
  if (onlyDevices && c.devices === 'groups' && !c.groups.length) return { warn: true, text: 'Es ist keine Gruppe ausgewählt' };
  return { text: [counted(kinds.length, 'Art von Meldung', 'Arten von Meldungen'), c.lastOk ? `zuletzt geschickt ${relative(c.lastOk)}` : 'noch nichts geschickt'].join(' · ') };
}

/** `onChange(channels)`: for the state in the list of the settings */
export default function ChannelSettings({ onChange }) {
  const { data: channels, error, reload, setData } = useLoad('channels', (signal) => api.get('/api/settings/channels', signal));
  const [open, setOpen] = useState(null);
  const take = (list) => { setData(list); onChange(list); };
  return (
    <SetCard title="Kanäle"
      description="Nexus schickt Störungen in einen Kanal, den das ganze Team liest. Das ist unabhängig davon, was einzelne Benutzer unter „Meldungen“ für sich eingestellt haben. Persönliches wie Termine und Erinnerungen landet nie in einem Kanal."
      actions={<><div className="spacer" /><button type="button" className="btn primary" onClick={() => setOpen({})}><Plus size={15} /> Kanal hinzufügen</button></>}>
      {!channels ? <Skeleton error={error} onRetry={reload} /> : !channels.length ? <p className="hint">Noch kein Kanal eingerichtet.</p> : (
        <div className="set-rows">
          {channels.map((c) => {
            const { text, warn } = about(c);
            return (
              <div key={c.id} className="set-row us-row">
                <button type="button" className="us-main" onClick={() => setOpen(c)}>
                  <span className="set-row-text"><strong>{c.name} <span className="faint">{TYPES[c.type]}</span></strong><small className={warn ? 'warn-text' : ''}>{text}</small></span>
                  <ChevronRight size={16} className="faint" />
                </button>
              </div>
            );
          })}
        </div>
      )}
      {/* outside the settings column, see UserSettings.jsx */}
      {open && createPortal(<ChannelDialog channel={open.id ? open : null} onChange={take} onDone={(list) => { take(list); setOpen(null); }} onClose={() => setOpen(null)} />, document.body)}
    </SetCard>
  );
}
