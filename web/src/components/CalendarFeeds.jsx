import { useState } from 'react';
import { createPortal } from 'react-dom';
import { CalendarPlus, Pencil, RefreshCw } from 'lucide-react';
import { api } from '../api.js';
import { isAdmin } from '../access.js';
import { counted, relative } from '../format.js';
import { Modal, Skeleton, toast, useBusy, useLoad } from './ui.jsx';
import { Guide, SetCard, SetRow, Toggle } from './settingsUi.jsx';

const COLORS = ['#2563eb', '#16a34a', '#d97706', '#dc2626', '#7c3aed', '#0891b2', '#db2777', '#64748b'];

function FeedDialog({ feed, onDone, onClose }) {
  const [v, setV] = useState({ name: feed?.name || '', url: '', color: feed?.color || '' });
  const [error, setError] = useState('');
  const [busy, once] = useBusy();
  const set = (patch) => setV((x) => ({ ...x, ...patch }));
  const save = once(async () => {
    setError('');
    const body = { name: v.name, ...(v.color && { color: v.color }), ...(v.url.trim() && { url: v.url }) };
    try { onDone(feed ? await api.put(`/api/planner/calendars/${feed.id}`, body) : await api.post('/api/planner/calendars', body)); toast(feed ? 'Gespeichert' : 'Kalender eingebunden'); } catch (e) { setError(e.message); }
  });
  const remove = once(async () => {
    if (!window.confirm(`Kalender „${feed.name}“ entfernen? Beim Anbieter bleibt er unverändert.`)) return;
    try { onDone(await api.del(`/api/planner/calendars/${feed.id}`)); toast('Kalender entfernt'); } catch (e) { setError(e.message); }
  });
  return (
    <Modal title={feed ? feed.name : 'Kalender einbinden'} onClose={onClose}
      footer={<>{feed && <button type="button" className="btn danger" onClick={remove} disabled={busy}>Entfernen</button>}<div className="spacer" /><button type="button" className="btn" onClick={onClose}>Abbrechen</button>
        <button type="button" className="btn primary" onClick={save} disabled={busy || (!feed && !v.url.trim())}>{busy ? 'Lade…' : feed ? 'Speichern' : 'Einbinden'}</button></>}>
      <div className="stack">
        {error && <div className="error-box">{error}</div>}
        {!feed && (
          <Guide label="Wo finde ich die Adresse?">
            <li><span><b>Google Kalender</b> (im Browser): Einstellungen des Kalenders → „Privatadresse im iCal-Format“.</span></li>
            <li><span><b>Apple</b>: in der Kalender-App beim iCloud-Kalender „Öffentlicher Kalender“ einschalten und den Link kopieren.</span></li>
            <li><span><b>Outlook</b> (im Browser): Einstellungen → Kalender → Freigegebene Kalender → „Kalender veröffentlichen“, dann den ICS-Link nehmen.</span></li>
            <li><span><b>Nextcloud</b>: beim Kalender auf das Teilen-Symbol, „Link teilen“, dann den Abo-Link kopieren.</span></li>
          </Guide>
        )}
        <label className="field"><span>Adresse</span><input type="url" value={v.url} onChange={(e) => set({ url: e.target.value })} placeholder={feed ? `${feed.host} (gespeichert)` : 'https://… oder webcal://…'} autoComplete="off" autoFocus={!feed} />
          <small className="hint">{feed ? 'Nur ausfüllen, wenn sich die Adresse geändert hat.' : 'Wer diese Adresse hat, kann den Kalender lesen. Nexus speichert sie nur in deinem Konto.'}{isAdmin() ? '' : ' Adressen im Heimnetz kann nur ein Admin einbinden.'}</small></label>
        <label className="field"><span>Name</span><input value={v.name} onChange={(e) => set({ name: e.target.value })} placeholder="Aus dem Kalender übernehmen" /></label>
        <div className="field">
          <span>Farbe</span>
          <span className="pl-swatches" role="group" aria-label="Farbe">
            {COLORS.map((c) => <button key={c} type="button" className={v.color === c ? 'on' : ''} style={{ background: c }} aria-label={`Farbe ${c}`} aria-pressed={v.color === c} onClick={() => set({ color: c })} />)}
          </span>
        </div>
      </div>
    </Modal>
  );
}

export default function CalendarFeeds() {
  const { data: feeds, setData, error, reload } = useLoad('calendars', (signal) => api.get('/api/planner/calendars', signal));
  const [dialog, setDialog] = useState(null);
  const [busy, once] = useBusy();
  const act = (job) => once(async () => { try { setData(await job()); } catch (e) { toast(e.message, true); reload(); } })();
  const state = (f) => (f.error ? `Nicht erreichbar: ${f.error}${f.fetched_at ? `, Stand ${relative(f.fetched_at)}` : ''}` : `${counted(f.events, 'Termin', 'Termine')} · ${f.host} · abgerufen ${relative(f.fetched_at)}`);
  return (
    <SetCard title="Fremde Kalender" description="Termine aus Google, Apple, Outlook oder Nextcloud im Planer und auf dem Dashboard. Nur lesend, alle zwei Stunden abgerufen, und nur für dich sichtbar."
      actions={<><div className="spacer" /><button type="button" className="btn primary" onClick={() => setDialog({})}><CalendarPlus size={15} /> Kalender einbinden</button></>}>
      {!feeds ? <Skeleton error={error} onRetry={reload} /> : !feeds.length ? <p className="muted">Noch kein Kalender eingebunden.</p> : (
        <div className="set-rows">
          {feeds.map((f) => (
            <SetRow key={f.id} title={<span className="row" style={{ gap: 8 }}><i className="pl-bin" style={{ background: f.color }} />{f.name}</span>} description={<span className={f.error ? 'warn-text' : undefined}>{state(f)}</span>}>
              <span className="btn-group" style={{ alignItems: 'center' }}>
                <button type="button" className="btn sm icon ghost" disabled={busy} onClick={() => act(() => api.post(`/api/planner/calendars/${f.id}/refresh`))} title="Jetzt abrufen" aria-label={`${f.name} jetzt abrufen`}><RefreshCw size={14} /></button>
                <button type="button" className="btn sm icon ghost" onClick={() => setDialog({ feed: f })} title="Bearbeiten" aria-label={`${f.name} bearbeiten`}><Pencil size={14} /></button>
                <Toggle checked={f.shown} disabled={busy} onChange={(shown) => act(() => api.put(`/api/planner/calendars/${f.id}`, { shown }))} label={`${f.name} anzeigen`} />
              </span>
            </SetRow>
          ))}
        </div>
      )}
      {dialog && createPortal(<FeedDialog feed={dialog.feed} onDone={(next) => { setData(next); setDialog(null); }} onClose={() => setDialog(null)} />, document.body)}
    </SetCard>
  );
}
