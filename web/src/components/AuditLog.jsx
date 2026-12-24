import { useState } from 'react';
import { Download, Search } from 'lucide-react';
import { api } from '../api.js';
import { counted, dateTime } from '../format.js';
import { Field, Skeleton, toast, useBusy, useLoad } from './ui.jsx';
import { SetCard } from './settingsUi.jsx';

const value = (v) => v || '(leer)';

function Entry({ e, areas }) {
  return (
    <li className="au-row">
      <time dateTime={new Date(e.ts).toISOString()}>{dateTime(e.ts)}</time>
      <div className="au-main">
        <span><strong>{e.username || 'Nexus'}</strong> · {e.action}{e.target ? <>: <span className="au-target">{e.target}</span></> : null}</span>
        {e.detail.length > 0 && (
          <span className="au-detail">
            {e.detail.map((d) => <span key={d.f}>{d.f}{'b' in d && <>: <del>{value(d.a)}</del> → <ins>{value(d.b)}</ins></>}</span>)}
          </span>
        )}
        <small>{[areas[e.area] || e.area, e.ip, e.n > 1 && `${e.n}-mal kurz nacheinander`].filter(Boolean).join(' · ')}</small>
      </div>
    </li>
  );
}

export default function AuditLog() {
  const [filter, setFilter] = useState({ q: '', user: '', area: '' });
  const [older, setOlder] = useState({ key: '', items: [], more: false });
  const [days, setDays] = useState(null);
  const [busy, once] = useBusy();
  const query = new URLSearchParams(Object.entries(filter).filter(([, v]) => v.trim())).toString();
  const { data, error, stale, reload } = useLoad(query, (signal) => api.get(`/api/audit?${query}`, signal));
  const set = (k, v) => setFilter((f) => ({ ...f, [k]: v }));
  const mine = older.key === query && !stale ? older : { items: [], more: data?.more };
  const items = data ? [...data.items, ...mine.items] : [];
  const more = once(async () => {
    const last = items.at(-1);
    try {
      const r = await api.get(`/api/audit?${query}&before=${last.ts}-${last.id}`);
      setOlder({ key: query, items: [...mine.items, ...r.items], more: r.more });
    } catch (e) { toast(e.message, true); }
  });
  const keep = once(async () => {
    try { await api.put('/api/audit/settings', { days: Number(days) }); setOlder({ key: '', items: [], more: false }); await reload(); setDays(null); toast('Gespeichert'); } catch (e) { toast(e.message, true); }
  });
  const filtered = Boolean(query);
  return (
    <>
      <SetCard title="Einträge" description="Wer was geändert hat: Anmeldungen, Benutzer, Einstellungen und alles, was für alle gleich ist. Private Daten stehen hier nicht, von Passwörtern nur, dass sie geändert wurden."
        actions={<><span className="hint">{filtered ? 'Die CSV-Datei enthält nur die gefilterten Einträge.' : ''}</span><div className="spacer" /><a className="btn" href={`/api/audit.csv?${query}`}><Download size={15} /> Als CSV</a></>}>
        <div className="au-filter">
          <div className="search"><Search size={15} /><input value={filter.q} onChange={(e) => set('q', e.target.value)} placeholder="Suchen" aria-label="Protokoll durchsuchen" /></div>
          <select value={filter.user} onChange={(e) => set('user', e.target.value)} aria-label="Benutzer"><option value="">Alle Benutzer</option>{(data?.users || []).map((u) => <option key={u} value={u}>{u}</option>)}</select>
          <select value={filter.area} onChange={(e) => set('area', e.target.value)} aria-label="Bereich"><option value="">Alle Bereiche</option>{Object.entries(data?.areas || {}).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select>
        </div>
        {!data ? <Skeleton lines={6} error={error} onRetry={reload} /> : !items.length ? <p className="muted">{filtered ? 'Dazu gibt es keinen Eintrag.' : 'Noch keine Einträge.'}</p> : (
          <>
            <ul className={`au-list ${stale ? 'stale' : ''}`}>{items.map((e) => <Entry key={e.id} e={e} areas={data.areas} />)}</ul>
            {mine.more && <button type="button" className="btn au-more" onClick={more} disabled={busy}>Ältere anzeigen</button>}
          </>
        )}
      </SetCard>
      {data && (
        <SetCard title="Aufbewahren" description="Ältere Einträge löscht Nexus."
          actions={<><div className="spacer" /><button type="button" className="btn primary" onClick={keep} disabled={busy || days === null || Number(days) === data.days}>Speichern</button></>}>
          <Field field={{ key: 'days', label: 'Tage', type: 'number', step: 1, hint: `30 bis 3650, zurzeit ${counted(data.days, 'Tag', 'Tage')}` }} value={days ?? data.days} onChange={(_, v) => setDays(v)} />
        </SetCard>
      )}
    </>
  );
}
