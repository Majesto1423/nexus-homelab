import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import CrudTable from '../components/CrudTable.jsx';
import { api } from '../api.js';
import { cidrSize, ipInCidr } from '../format.js';
import { Skeleton, TabRow, toast, useLoad, usePoll } from '../components/ui.jsx';
import NetDevices from '../components/NetDevices.jsx';
import NetDeviceEditor, { useSwitches } from '../components/NetDeviceEditor.jsx';
import NetNeighbors from '../components/NetNeighbors.jsx';
import NetPlan from '../components/NetPlan.jsx';
import SubnetAddresses from '../components/NetAddresses.jsx';
import NetInternet from '../components/NetInternet.jsx';
import NetTools from '../components/NetTools.jsx';
import NetUnifiImport from '../components/NetUnifiImport.jsx';
import { SnmpProfiles } from '../components/SnmpProfiles.jsx';

const TABS = ['devices', 'plan', 'internet', 'new', 'subnets', 'tools'];

export default function Network() {
  const [params, setParams] = useSearchParams();
  // the network scan used to have its own tab; old links land in the tools
  const asked = params.get('tab') === 'scan' ? 'tools' : params.get('tab');
  const tab = TABS.includes(asked) ? asked : 'devices';
  const setTab = (t) => setParams(t === 'devices' ? {} : { tab: t }, { replace: true });
  // other pages (e.g. Proxmox) link here to document a device: ?new=1&ip=…&hostname=…
  const [editing, setEditing] = useState(() => (params.get('new')
    ? { ip: params.get('ip') || '', hostname: params.get('hostname') || '', kind: params.get('kind') || '', mac: params.get('mac') || '', monitor: 'ping' }
    : null));
  const [initialQuery] = useState(() => params.get('q') || '');
  useEffect(() => { if (params.get('new') || params.get('q')) setParams({}, { replace: true }); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const [devices, setDevices] = useState(null);
  const [noDevices, setNoDevices] = useState(null); // why there are none
  const { data: subnets, error: noSubnets, reload: loadSubnets, setData: setSubnets } = useLoad('subnets', (signal) => api.get('/api/subnets', signal));
  const [neighbors, setNeighbors] = useState(null);
  const [noNeighbors, setNoNeighbors] = useState(null);
  const [limits, setLimits] = useState({});
  const [profiles, setProfiles] = useState(null); // open dialog with the SNMP access profiles
  const [version, setVersion] = useState(0); // counts saved changes, so the plan loads again
  const [unifi, setUnifi] = useState({ ready: false, open: false });
  const [plans, setPlans] = useState([]);
  const switches = useSwitches();

  const loadDevices = () => api.get('/api/net-devices').then(setDevices).catch(setNoDevices);
  const loadNeighbors = () => api.get('/api/net-neighbors').then(setNeighbors).catch(setNoNeighbors);
  // keep the status fresh
  usePoll(() => { if (tab === 'devices' || tab === 'subnets' || tab === 'tools') loadDevices(); }, 30000, [tab]);
  usePoll(loadNeighbors, 60000, []);

  useEffect(() => {
    api.get('/api/net-plans').then(setPlans).catch(() => {});
    api.get('/api/settings').then((s) => setLimits(s.alerts || {})).catch(() => {});
    api.get('/api/net-devices/unifi/ready').then((r) => setUnifi((u) => ({ ...u, ready: r.configured }))).catch(() => {});
  }, []);

  const changed = () => {
    api.get('/api/net-plans').then(setPlans).catch(() => {});
    setEditing(null);
    setVersion((x) => x + 1);
    loadDevices();
    loadNeighbors();
    // the first check of a new device takes a moment
    setTimeout(loadDevices, 2500);
  };
  const openProfiles = () => api.get('/api/snmp-profiles').then(setProfiles).catch((e) => toast(e.message, true));
  const unknown = neighbors?.items.filter((n) => !n.ignored).length || 0;

  const subnetStats = useMemo(() => Object.fromEntries((subnets || []).map((s) => [s.id, (devices || []).filter((d) => ipInCidr(d.ip, s.cidr)).length])), [subnets, devices]);

  const planName = (id) => plans.find((p) => p.id === id)?.name || null;
  const subnetColumns = [
    { key: 'name', label: 'Name', render: (r) => <strong>{r.name}</strong> },
    { key: 'cidr', label: 'Netz', className: 'mono' },
    { key: 'vlan', label: 'VLAN' },
    { key: 'gateway', label: 'Gateway', className: 'mono' },
    { key: 'dns', label: 'DNS', className: 'mono' },
    { key: 'dhcp_range', label: 'DHCP-Bereich', className: 'mono' },
    ...(plans.length > 1 ? [{ key: 'plan_id', label: 'Netzplan', render: (r) => planName(r.plan_id) || <span className="faint">automatisch</span> }] : []),
    {
      key: 'usage', label: 'Belegt', render: (r) => {
        const size = cidrSize(r.cidr);
        return <span className="mono">{subnetStats[r.id] || 0}{size ? ` / ${size}` : ''}</span>;
      },
    },
  ];

  const subnetFields = [
    { key: 'name', label: 'Name', required: true, placeholder: 'Heimnetz' },
    { key: 'cidr', label: 'Netz (CIDR)', required: true, placeholder: '192.168.1.0/24' },
    { key: 'vlan', label: 'VLAN-ID', type: 'number', step: 1 },
    { key: 'gateway', label: 'Gateway', placeholder: '192.168.1.1' },
    { key: 'dns', label: 'DNS-Server', placeholder: '192.168.1.1' },
    { key: 'dhcp_range', label: 'DHCP-Bereich', placeholder: '192.168.1.100 – 192.168.1.200' },
    ...(plans.length > 1 ? [{
      key: 'plan_id', label: 'Netzplan', type: 'select', options: [['', 'Automatisch'], ...plans.map((p) => [p.id, p.name])],
      hint: 'Geräte mit einer Adresse aus diesem Netz landen in diesem Netzplan',
    }] : []),
    { key: 'notes', label: 'Notizen', type: 'textarea', full: true },
  ];

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Netzwerk</h1>
          <div className="sub">Geräte, Überwachung, VLANs und Subnetze</div>
        </div>
        <div className="spacer" />
        <TabRow className="seg net-tabs" open={`${tab} ${unknown}`}>
          <button className={tab === 'devices' ? 'on' : ''} onClick={() => setTab('devices')}>Geräte</button>
          <button className={tab === 'plan' ? 'on' : ''} onClick={() => setTab('plan')}>Netzplan</button>
          <button className={tab === 'internet' ? 'on' : ''} onClick={() => setTab('internet')}>Internet</button>
          <button className={tab === 'new' ? 'on' : ''} onClick={() => setTab('new')}>Neu im Netz{unknown > 0 && <span className="seg-count">{unknown}</span>}</button>
          <button className={tab === 'subnets' ? 'on' : ''} onClick={() => setTab('subnets')}>Subnetze & VLANs</button>
          <button className={tab === 'tools' ? 'on' : ''} onClick={() => setTab('tools')}>Werkzeuge</button>
        </TabRow>
      </div>
      {tab === 'internet' ? (
        <NetInternet />
      ) : tab === 'new' ? (
        <NetNeighbors data={neighbors} error={noNeighbors} onRetry={() => { setNoNeighbors(null); loadNeighbors(); }} onData={setNeighbors} onAdd={setEditing} onImported={loadDevices} />
      ) : !subnets || (!devices && tab !== 'plan') ? (
        <div className="card card-pad"><Skeleton lines={5} error={noSubnets || noDevices} onRetry={() => { setNoDevices(null); loadDevices(); loadSubnets(); }} /></div>
      ) : tab === 'devices' ? (
        <NetDevices devices={devices} subnets={subnets} switchLabel={switches.label} limits={limits}
          onEdit={setEditing} onProfiles={openProfiles} onChanged={changed} initialQuery={initialQuery} plans={plans}
          onUnifi={unifi.ready ? () => setUnifi((u) => ({ ...u, open: true })) : null} />
      ) : tab === 'plan' ? (
        <NetPlan subnets={subnets} version={version} onAddDevice={setEditing} onPlans={setPlans} />
      ) : tab === 'tools' ? (
        <NetTools devices={devices} subnets={subnets} onAdd={setEditing} onImported={() => { loadDevices(); setTab('devices'); }} />
      ) : (
        <div className="stack">
          <CrudTable endpoint="/api/subnets" title="Subnetze" singular="Subnetz"
            columns={subnetColumns} fields={subnetFields} defaultSort={{ key: 'vlan', dir: 1 }}
            rows={subnets} onChange={setSubnets} emptyText="Noch keine Subnetze erfasst." />
          <SubnetAddresses subnets={subnets} version={version} onAdd={setEditing} />
        </div>
      )}
      {editing && (
        <NetDeviceEditor device={editing} onClose={() => setEditing(null)} onSaved={changed}
          onDeleted={() => { toast('Gelöscht'); changed(); }} />
      )}
      {unifi.open && <NetUnifiImport onClose={() => { setUnifi((u) => ({ ...u, open: false })); changed(); }} onDone={changed} />}
      {profiles && <SnmpProfiles profiles={profiles} onChanged={openProfiles} onClose={() => setProfiles(null)} />}
    </>
  );
}
