import { useEffect, useMemo, useState } from 'react';
import { PlugZap, Plus, Trash2 } from 'lucide-react';
import { api } from '../api.js';
import { portList } from '../rackModels.js';
import { MaintenanceEditor } from '../pages/Services.jsx';
import { Field, Modal, toast } from './ui.jsx';
import { IpInput } from './NetAddresses.jsx';
import { ProfileEditor, TestResult, loadProfiles, versionText } from './SnmpProfiles.jsx';

export const KINDS = ['Server', 'VM', 'LXC', 'Router', 'Switch', 'Access Point', 'Firewall', 'NAS', 'Drucker', 'IoT', 'Client', 'Sonstiges'];
const KEYS = ['hostname', 'ip', 'mac', 'vlan', 'kind', 'location', 'plan_id', 'switch_device', 'switch_port', 'ports', 'inventory_id', 'notes', 'monitor', 'snmp_profile', 'snmp_version'];
const LIMITS = [['cpu', 'CPU', '%', 'netCpu'], ['mem', 'RAM', '%', 'netMem'], ['temp', 'Temperatur', '°C', 'netTemp']];
const TONER = ['toner', 'Toner und Tinte', '%', 'netToner'];

// rack devices with ports, e.g. switches, that a network device can be plugged into
export function useSwitches() {
  const [racks, setRacks] = useState([]);
  useEffect(() => { api.get('/api/racks').then(setRacks).catch(() => {}); }, []);
  return useMemo(() => {
    const list = racks.flatMap((r) => r.devices.map((d) => ({ device: d, rack: r, ports: portList(d) })).filter((x) => x.ports.length));
    const byId = new Map(list.map((s) => [s.device.id, s]));
    return {
      list,
      multi: racks.length > 1,
      label: (d) => {
        const s = byId.get(d.switch_device);
        return s ? `${s.device.name} · ${s.ports[d.switch_port]?.label ?? `Port ${d.switch_port + 1}`}` : null;
      },
      freePorts: (deviceId, selfId) => {
        const s = byId.get(Number(deviceId));
        if (!s) return [];
        const used = new Set();
        for (const c of s.rack.cables) {
          if (c.a_device === s.device.id) used.add(c.a_port);
          if (c.b_device === s.device.id) used.add(c.b_port);
        }
        for (const e of s.rack.endpoints || []) if (e.switch_device === s.device.id && e.id !== selfId) used.add(e.switch_port);
        return s.ports.filter((p) => !used.has(p.index));
      },
    };
  }, [racks]);
}

export default function NetDeviceEditor({ device, onClose, onSaved, onDeleted }) {
  const [v, setV] = useState(() => ({
    ...Object.fromEntries(KEYS.map((k) => [k, device?.[k] ?? ''])),
    id: device?.id,
    monitor: device?.monitor || 'none',
    snmp_version: device?.snmp_version || '2c',
    snmp_community: '',
    notify: device?.notify === undefined || device?.notify === null ? true : !!device.notify,
    may_be_off: !!device?.may_be_off,
    limits: { ...device?.limits },
    maintenance: device?.maintenance || [],
    groups: device?.groups || [],
  }));
  const switches = useSwitches();
  const [inventory, setInventory] = useState([]);
  const [plans, setPlans] = useState([]);
  const [profiles, setProfiles] = useState([]);
  const [groups, setGroups] = useState([]);
  const [unifi, setUnifi] = useState(false);
  const [defaults, setDefaults] = useState({});
  const [newProfile, setNewProfile] = useState(false);
  const [test, setTest] = useState(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    api.get('/api/inventory').then(setInventory).catch(() => {});
    api.get('/api/net-plans').then(setPlans).catch(() => {});
    api.get('/api/notify-groups').then(setGroups).catch(() => {});
    api.get('/api/settings').then((s) => setDefaults(s.alerts || {})).catch(() => {});
    api.get('/api/net-devices/unifi/ready').then((r) => setUnifi(!!r.configured)).catch(() => {});
    loadProfiles().then((list) => {
      setProfiles(list);
      // with a single access there is nothing to choose for a new device
      if (!device?.id && device?.kind === 'Drucker') setV((s) => ({ ...s, may_be_off: true }));
      if (!device?.id && list.length === 1) setV((s) => ({ ...s, snmp_profile: list[0].id }));
    });
  }, []);

  const set = (k, x) => {
    setV((s) => ({ ...s, [k]: x, ...(k === 'switch_device' ? { switch_port: '' } : {}),
      // printers sleep or are switched off; only a suggestion while the device is new
      ...(k === 'kind' && !s.id ? { may_be_off: x === 'Drucker' } : {}) }));
    setTest(null);
  };
  const snmp = v.monitor === 'snmp';
  const viaUnifi = v.monitor === 'unifi';
  const monitored = v.monitor !== 'none';
  const macOk = /^[0-9a-f]{12}$/i.test(String(v.mac || '').replace(/[^0-9a-f]/gi, ''));

  const base = [
    { key: 'hostname', label: 'Hostname', required: true, placeholder: 'pve01' },
    {
      key: 'ip', label: 'IP-Adresse', component: IpInput,
      props: { deviceId: v.id, mac: v.mac, onPick: (ip, vlan) => { set('ip', ip); if (v.vlan === '' && vlan !== null && vlan !== undefined) set('vlan', vlan); } },
    },
    { key: 'mac', label: 'MAC-Adresse', placeholder: 'aa:bb:cc:dd:ee:ff' },
    { key: 'kind', label: 'Typ', datalist: KINDS },
    { key: 'vlan', label: 'VLAN', type: 'number', step: 1 },
    { key: 'location', label: 'Standort', placeholder: 'Büro' },
    // with one network plan there is nothing to choose
    ...(plans.length > 1 || v.plan_id ? [{
      key: 'plan_id', label: 'Netzplan', type: 'select',
      options: [['', 'Automatisch'], ...plans.map((p) => [p.id, p.name])],
      hint: v.plan_id ? undefined : 'Über UniFi, das Subnetz oder seine Verbindungen',
    }] : []),
    {
      key: 'switch_device', label: 'Angeschlossen an', type: 'select',
      options: [['', '– nicht zugeordnet –'], ...switches.list.map((s) => [s.device.id, `${s.device.name}${switches.multi ? ` (${s.rack.name})` : ''}`])],
      hint: switches.list.length ? undefined : 'Lege zuerst einen Switch im Serverschrank an',
    },
    ...(v.switch_device ? [{
      key: 'switch_port', label: 'Port', type: 'select',
      options: [['', '– Port wählen –'], ...switches.freePorts(v.switch_device, v.id).map((p) => [p.index, p.label])],
    }] : []),
    { key: 'ports', label: 'Offene Ports / Dienste', placeholder: '22 SSH, 8006 Proxmox' },
    { key: 'inventory_id', label: 'Inventar-Eintrag', type: 'select', options: [['', '– keiner –'], ...inventory.map((i) => [i.id, i.name])] },
    { key: 'notes', label: 'Notizen', type: 'textarea', full: true },
  ];
  const monitoring = [
    {
      key: 'monitor', label: 'Überwachung', type: 'select',
      options: [['none', 'Keine'], ['ping', 'Ping'], ['snmp', 'Ping und SNMP'], ...(unifi || viaUnifi ? [['unifi', 'Status aus UniFi']] : [])],
      hint: viaUnifi ? (macOk ? 'Fragt UniFi statt des Geräts, ob es verbunden ist. Für Geräte hinter einer Firewall, die Ping und SNMP sperrt; ohne Antwortzeit.'
        : 'Braucht die MAC-Adresse: darüber findet UniFi das Gerät')
        : monitored && !v.ip ? 'Ohne IP-Adresse wird der Hostname benutzt' : snmp ? 'Ports, Datenraten, CPU, RAM und Temperatur, soweit das Gerät sie liefert' : undefined,
    },
    ...(snmp ? [{
      key: 'snmp_profile', label: 'SNMP-Zugang', type: 'select',
      options: [['', 'Eigene Community'], ...profiles.map((p) => [p.id, `${p.name} (${versionText(p.version)})`])],
    }] : []),
    ...(snmp && !v.snmp_profile ? [
      { key: 'snmp_community', label: 'Community', type: 'password', placeholder: device?.has_community ? 'hinterlegt, leer lassen zum Behalten' : 'public' },
      { key: 'snmp_version', label: 'SNMP-Version', type: 'select', options: [['2c', 'v2c'], ['1', 'v1']] },
    ] : []),
  ];

  const body = () => {
    const b = { ...v };
    delete b.id;
    if (!snmp) { delete b.snmp_community; delete b.snmp_version; delete b.snmp_profile; }
    return b;
  };
  const save = async (e) => {
    e?.preventDefault();
    if (busy === 'save') return;
    setBusy('save');
    setError('');
    try {
      const row = v.id ? await api.put(`/api/net-devices/${v.id}`, body()) : await api.post('/api/net-devices', body());
      toast('Gespeichert');
      onSaved(row);
    } catch (err) {
      setError(err.message);
      setBusy('');
    }
  };
  const remove = async () => {
    if (!window.confirm(`„${device.hostname}“ mit allen Messwerten löschen?`)) return;
    try {
      await api.del(`/api/net-devices/${v.id}`);
      onDeleted?.();
    } catch (err) {
      setError(err.message);
    }
  };
  const runTest = async () => {
    setBusy('test');
    setError('');
    setTest(null);
    try {
      setTest(await api.post('/api/snmp-test', { id: v.id, ip: v.ip, hostname: v.hostname, snmp_profile: v.snmp_profile, snmp_community: v.snmp_community, snmp_version: v.snmp_version }));
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy('');
    }
  };
  const limitHint = (key) => { const g = defaults[key]; return g ? `allgemein ${g}` : 'allgemein aus'; };

  if (newProfile) {
    return (
      <ProfileEditor host={v.ip || v.hostname} onClose={() => setNewProfile(false)}
        onSaved={(p) => { setProfiles((l) => [...l, p]); set('snmp_profile', p.id); setNewProfile(false); }} />
    );
  }

  return (
    <Modal wide title={v.id ? 'Gerät bearbeiten' : 'Gerät hinzufügen'} onClose={onClose}
      footer={(
        <>
          {v.id && <button className="btn danger" onClick={remove}><Trash2 size={15} /> Löschen</button>}
          <div className="spacer" />
          <button className="btn" onClick={onClose}>Abbrechen</button>
          <button className="btn primary" onClick={save} disabled={busy === 'save'}>Speichern</button>
        </>
      )}>
      <form className="form-grid" onSubmit={save} autoComplete="off">
        {base.map((f) => <Field key={f.key} field={f} value={v[f.key]} onChange={set} />)}
        <h3 className="full net-form-head">Überwachung</h3>
        {monitoring.map((f) => <Field key={f.key} field={f} value={v[f.key]} onChange={set} />)}
        {snmp && (
          <div className="full btn-group">
            <button type="button" className="btn" onClick={runTest} disabled={!!busy || !(v.ip || v.hostname)}><PlugZap size={15} /> {busy === 'test' ? 'Teste…' : 'Verbindung testen'}</button>
            <button type="button" className="btn ghost" onClick={() => setNewProfile(true)}><Plus size={15} /> Neuer SNMP-Zugang</button>
          </div>
        )}
        {test && <div className="full"><TestResult result={test} /></div>}
        {monitored && (
          <div className="full"><Field field={{ key: 'notify', label: 'Meldungen zu diesem Gerät', type: 'checkbox' }} value={v.notify} onChange={set} />
            <Field field={{ key: 'may_be_off', label: 'Darf ausgeschaltet sein: kein Alarm, wenn es nicht antwortet', type: 'checkbox' }} value={v.may_be_off} onChange={set} /></div>
        )}
        {monitored && v.notify && groups.length > 0 && (
          <div className="full field">
            <span>Gruppen, die Meldungen zu diesem Gerät bekommen</span>
            <div className="field-toggles">
              {groups.map((g) => (
                <label key={g.id} className="check">
                  <input type="checkbox" checked={v.groups.includes(g.id)}
                    onChange={(e) => setV((s) => ({ ...s, groups: e.target.checked ? [...s.groups, g.id] : s.groups.filter((x) => x !== g.id) }))} /> {g.name}
                </label>
              ))}
            </div>
          </div>
        )}
        {snmp && v.notify && (
          <div className="full net-limits">
            <span className="net-limits-head">Melden ab <span className="faint">leer = allgemeiner Wert aus den Einstellungen, 0 = aus</span></span>
            {(device?.printer || v.kind === 'Drucker' ? [TONER, ...LIMITS] : LIMITS).map(([k, l, unit, key]) => (
              <label key={k} className="field">
                <span>{l} ({k === 'toner' ? 'unter %' : unit})</span>
                <input type="number" min={0} max={k === 'temp' ? 120 : 100} value={v.limits[k] ?? ''} placeholder={limitHint(key)}
                  onChange={(e) => setV((s) => ({ ...s, limits: { ...s.limits, [k]: e.target.value === '' ? undefined : Number(e.target.value) } }))} />
              </label>
            ))}
          </div>
        )}
        <button type="submit" hidden />
      </form>
      {monitored && <MaintenanceEditor value={v.maintenance} onChange={(m) => setV((s) => ({ ...s, maintenance: m }))} description="Zeiten ohne Prüfung und ohne Meldungen, z. B. für nächtliche Neustarts" />}
      {error && <div className="error-box" style={{ marginTop: 14 }}>{error}</div>}
    </Modal>
  );
}
