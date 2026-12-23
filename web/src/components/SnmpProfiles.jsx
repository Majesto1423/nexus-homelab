import { useState } from 'react';
import { KeyRound, Pencil, PlugZap, Plus, Trash2 } from 'lucide-react';
import { api } from '../api.js';
import { counted } from '../format.js';
import { Field, Modal, toast } from './ui.jsx';

const AUTH = [['', 'Keine Anmeldung'], ['sha', 'SHA'], ['sha224', 'SHA-224'], ['sha256', 'SHA-256'], ['sha384', 'SHA-384'], ['sha512', 'SHA-512'], ['md5', 'MD5 (veraltet)']];
const PRIV = [['', 'Keine Verschlüsselung'], ['aes', 'AES (128 Bit)'], ['aes256b', 'AES-256 (Blumenthal)'], ['aes256r', 'AES-256 (Reeder, Cisco)']];
const label = (list, v) => list.find(([k]) => k === v)?.[1];

export const versionText = (v) => (v === '3' ? 'SNMPv3' : v === '1' ? 'SNMPv1' : 'SNMPv2c');

// result line of the connection test, also used in the device form
export function TestResult({ result }) {
  if (!result) return null;
  if (!result.ok) return <div className="error-box">{result.error}</div>;
  return (
    <div className="info-box snmp-ok">
      <strong>{result.name || 'Verbindung steht'}</strong> antwortet in {result.latency} ms · {counted(result.ports, 'Port', 'Ports')}
      {result.values.length > 0 && <> · liefert {result.values.join(', ')}</>}
      {result.descr && <div className="faint">{result.descr}</div>}
    </div>
  );
}

// one access profile; `host` prefills the address for the test
export function ProfileEditor({ profile, host: initialHost, onClose, onSaved }) {
  const [v, setV] = useState(() => ({
    name: '', version: '3', port: 161, username: '', auth_protocol: 'sha', priv_protocol: 'aes',
    ...Object.fromEntries(Object.entries(profile || {}).map(([k, x]) => [k, x ?? ''])),
    community: '', auth_key: '', priv_key: '',
  }));
  const [host, setHost] = useState(initialHost || '');
  const [test, setTest] = useState(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const set = (k, x) => { setV((s) => ({ ...s, [k]: x })); setTest(null); };
  const stored = (has, text) => (has ? 'hinterlegt, leer lassen zum Behalten' : text);

  const fields = [
    { key: 'name', label: 'Name', required: true, placeholder: 'UniFi' },
    { key: 'version', label: 'Version', type: 'select', options: [['3', 'SNMPv3 (verschlüsselt)'], ['2c', 'SNMPv2c'], ['1', 'SNMPv1']] },
    ...(v.version === '3' ? [
      { key: 'username', label: 'Benutzername', required: true },
      { key: 'port', label: 'Port', type: 'number', step: 1 },
      { key: 'auth_protocol', label: 'Anmeldung', type: 'select', options: AUTH },
      ...(v.auth_protocol ? [{ key: 'auth_key', label: 'Anmelde-Passwort', type: 'password', placeholder: stored(profile?.has_auth_key, 'mindestens 8 Zeichen') }] : []),
      ...(v.auth_protocol ? [{ key: 'priv_protocol', label: 'Verschlüsselung', type: 'select', options: PRIV }] : []),
      ...(v.auth_protocol && v.priv_protocol ? [{ key: 'priv_key', label: 'Verschlüsselungs-Passwort', type: 'password', placeholder: stored(profile?.has_priv_key, 'mindestens 8 Zeichen'), hint: 'Bei UniFi dasselbe wie das Anmelde-Passwort' }] : []),
    ] : [
      { key: 'community', label: 'Community', type: 'password', placeholder: stored(profile?.has_community, 'public') },
      { key: 'port', label: 'Port', type: 'number', step: 1 },
    ]),
  ];

  const save = async (e) => {
    e?.preventDefault();
    if (busy) return;
    setBusy('save');
    setError('');
    try {
      onSaved(profile ? await api.put(`/api/snmp-profiles/${profile.id}`, v) : await api.post('/api/snmp-profiles', v));
    } catch (err) {
      setError(err.message);
      setBusy('');
    }
  };
  const runTest = async () => {
    setBusy('test');
    setError('');
    setTest(null);
    try {
      setTest(await api.post('/api/snmp-test', { ip: host, profile: { ...v, id: profile?.id } }));
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy('');
    }
  };

  return (
    <Modal title={profile ? 'SNMP-Zugang bearbeiten' : 'Neuer SNMP-Zugang'} onClose={onClose}
      footer={<><div className="spacer" /><button className="btn" onClick={onClose}>Abbrechen</button><button className="btn primary" onClick={save} disabled={!!busy}>Speichern</button></>}>
      <form className="form-grid" onSubmit={save} autoComplete="off">
        {fields.map((f) => <Field key={f.key} field={f} value={v[f.key]} onChange={set} />)}
        <button type="submit" hidden />
      </form>
      <div className="snmp-test">
        <label className="field">
          <span>Testen mit</span>
          <input className="mono" value={host} onChange={(e) => setHost(e.target.value)} placeholder="192.168.1.1" />
        </label>
        <button type="button" className="btn" onClick={runTest} disabled={!host.trim() || !!busy}><PlugZap size={15} /> {busy === 'test' ? 'Teste…' : 'Verbindung testen'}</button>
      </div>
      <TestResult result={test} />
      {error && <div className="error-box">{error}</div>}
    </Modal>
  );
}

export function SnmpProfiles({ profiles, onChanged, onClose }) {
  const [editing, setEditing] = useState(null);
  const remove = async (p) => {
    if (!window.confirm(`SNMP-Zugang „${p.name}“ löschen?`)) return;
    try {
      await api.del(`/api/snmp-profiles/${p.id}`);
      onChanged();
    } catch (e) {
      toast(e.message, true);
    }
  };
  if (editing) {
    return <ProfileEditor profile={editing.id ? editing : null} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); onChanged(); toast('Gespeichert'); }} />;
  }
  return (
    <Modal title="SNMP-Zugänge" onClose={onClose}
      footer={<><button className="btn" onClick={() => setEditing({})}><Plus size={15} /> Zugang</button><div className="spacer" /><button className="btn primary" onClick={onClose}>Fertig</button></>}>
      <p className="hint" style={{ margin: 0 }}>Zugangsdaten einmal hinterlegen und bei mehreren Geräten auswählen. Passwörter bleiben auf dem Server und werden hier nie angezeigt.</p>
      {!profiles.length ? <div className="empty"><KeyRound size={22} /><div>Noch kein Zugang angelegt.</div></div> : (
        <div className="snmp-list">
          {profiles.map((p) => (
            <div key={p.id} className="snmp-row">
              <div className="snmp-main">
                <strong>{p.name}</strong>
                <span className="faint">
                  {versionText(p.version)}{p.version === '3' ? ` · ${p.username} · ${[label(AUTH, p.auth_protocol || ''), label(PRIV, p.priv_protocol || '')].join(', ')}` : ''}
                  {p.port !== 161 && ` · Port ${p.port}`} · {p.devices} {p.devices === 1 ? 'Gerät' : 'Geräte'}
                </span>
              </div>
              <button className="btn sm icon ghost" aria-label={`${p.name} bearbeiten`} onClick={() => setEditing(p)}><Pencil size={14} /></button>
              <button className="btn sm icon ghost" aria-label={`${p.name} löschen`} onClick={() => remove(p)}><Trash2 size={14} /></button>
            </div>
          ))}
        </div>
      )}
    </Modal>
  );
}

export const loadProfiles = () => api.get('/api/snmp-profiles').catch(() => []);
