import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { DatabaseBackup, Download, RotateCcw, Trash2, Upload } from 'lucide-react';
import { api, uploadWithProgress } from '../api.js';
import { bytes, counted, dateTime, relative } from '../format.js';
import { todayIso } from '../planner.js';
import { Bar, Field, Modal, Skeleton, toast, useBusy, useLoad, usePolled } from './ui.jsx';
import { NumberRow, Pill, Result, SetCard, SetRow, ToggleRow, hourOptions, secretPh, weekdays } from './settingsUi.jsx';

const formOf = (s) => ({ ...s, pass: '', password: '' });

function stateOf(data) {
  const { state, settings, running } = data;
  if (running) return { tone: 'info', text: running.what === 'backup' ? 'Läuft gerade' : 'Wird eingelesen' };
  if (state.error) return { tone: 'warn', text: 'Fehlgeschlagen' };
  if (!settings.enabled) return { tone: 'off', text: 'Kein Zeitplan' };
  return state.lastOk ? { tone: 'ok', text: `Zuletzt ${relative(state.lastOk)}` } : { tone: 'info', text: 'Noch keins gelaufen' };
}

function Now({ data, setData, dirty }) {
  const [busy, once] = useBusy();
  const { state, settings, running } = data;
  const run = once(async () => { try { setData(await api.post('/api/backup/run')); } catch (e) { toast(e.message, true); } });
  // without a name the Android app asks twice, itself and through the download manager, but only one backup runs at a time
  const inApp = window.HomelabApp && { download: `nexus-backup-${todayIso()}${settings.encrypt && settings.hasPassword ? '.nexusbackup' : '.tar.gz'}` };
  return (
    <SetCard title="Stand" status={<Pill info={stateOf(data)} />}
      description="Gesichert wird alles: Datenbanken, Dateien, Briefe, Bilder, Zeichnungen und die gespeicherten Zugangsdaten."
      actions={<>
        {running ? <button type="button" className="btn" disabled><Download size={15} /> Alles herunterladen</button>
          : <a className="btn" href="/api/backup/download" {...inApp}><Download size={15} /> Alles herunterladen</a>}
        <div className="spacer" />
        <button type="button" className="btn primary" onClick={run} disabled={busy || !!running || dirty}><DatabaseBackup size={15} /> {running?.what === 'backup' ? 'Sichert…' : 'Jetzt sichern'}</button>
      </>}>
      {state.error && <div className="error-box">Das letzte Backup ({dateTime(state.lastTry)}) ist fehlgeschlagen. {state.error}</div>}
      <div className="set-rows">
        <SetRow title="Letztes Backup" description={state.lastOk ? [dateTime(state.lastOk), state.size && bytes(state.size), state.sec > 0 && counted(state.sec, 'Sekunde', 'Sekunden')].filter(Boolean).join(' · ') : 'Noch keins gelaufen'} />
        <SetRow title="Nächstes Backup" description={data.next ? dateTime(data.next) : 'Der Zeitplan ist ausgeschaltet'} />
        {running && <SetRow title={running.what === 'backup' ? 'Backup läuft' : 'Backup wird eingelesen'} description={`Seit ${dateTime(running.since)}${running.bytes ? `, ${bytes(running.bytes)} geschrieben` : ''}`} />}
      </div>
      {settings.enabled && settings.target === 'folder' && !settings.otherDisk && (
        <p className="hint warn-text">Der Zielordner liegt auf derselben Platte wie Nexus. Geht die Platte kaputt, ist auch das Backup weg.</p>
      )}
      {dirty && <p className="hint">„Jetzt sichern“ nimmt das gespeicherte Ziel. Speichere deine Änderungen zuerst.</p>}
    </SetCard>
  );
}

function Plan({ data, form, setForm, onSaved }) {
  const [busy, once] = useBusy();
  const [result, setResult] = useState(null);
  const saved = data.settings;
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const dirty = JSON.stringify(form) !== JSON.stringify(formOf(saved));
  const webdav = form.target === 'webdav';
  const place = ({ sameDisk, free }) => [free != null && `${bytes(free)} frei`, sameDisk && 'liegt auf derselben Platte wie Nexus'].filter(Boolean).join(', ');
  const test = once(async () => {
    setResult(null);
    try { const r = place(await api.post('/api/backup/test', form)); setResult({ ok: true, text: `Das Ziel ist erreichbar und beschreibbar${r ? ` (${r})` : ''}.` }); } catch (e) { setResult({ ok: false, text: e.message }); }
  });
  const save = once(async () => {
    setResult(null);
    try { onSaved(await api.put('/api/backup/settings', form)); setResult({ ok: true, text: 'Gespeichert.' }); } catch (e) { setResult({ ok: false, text: e.message }); }
  });
  return (
    <SetCard title="Zeitplan und Ziel" nav="Zeitplan" description="Am besten liegt das Ziel auf einem anderen Gerät, etwa auf einem NAS."
      actions={<>
        <button type="button" className="btn ghost" onClick={test} disabled={busy}>Ziel testen</button>
        <div className="spacer" />
        {dirty && <span className="hint set-dirty">Ungespeicherte Änderungen</span>}
        <button type="button" className="btn primary" onClick={save} disabled={busy || !(dirty || data.state.error)}>Speichern</button>
      </>}>
      <div className="set-rows">
        <ToggleRow title="Automatisch sichern" value={form.enabled} onChange={(v) => set('enabled', v)} />
        <SetRow title="Wann">
          <span className="row bk-when">
            <select value={form.every} onChange={(e) => set('every', e.target.value)} aria-label="Wie oft"><option value="day">Täglich</option><option value="week">Wöchentlich</option></select>
            {form.every === 'week' && <select value={form.weekday} onChange={(e) => set('weekday', Number(e.target.value))} aria-label="Wochentag">{[1, 2, 3, 4, 5, 6, 0].map((d) => <option key={d} value={d}>{weekdays[d]}</option>)}</select>}
            <select value={form.hour} onChange={(e) => set('hour', Number(e.target.value))} aria-label="Uhrzeit">{hourOptions}</select>
          </span>
        </SetRow>
        <NumberRow title="Aufbewahren" description="Ältere Backups am Ziel löscht Nexus." value={form.keep} onChange={(v) => set('keep', v)} unit="Backups" min={1} max={365} />
        <SetRow title="Ziel">
          <span className="seg" role="group" aria-label="Ziel">
            {[['folder', 'Ordner'], ['webdav', 'WebDAV']].map(([v, label]) => <button key={v} type="button" className={form.target === v ? 'on' : ''} aria-pressed={form.target === v} onClick={() => set('target', v)}>{label}</button>)}
          </span>
        </SetRow>
      </div>
      {webdav ? (
        <>
          <div className="form-grid">
            <Field field={{ key: 'url', label: 'Adresse des Ordners', placeholder: 'https://nas.example.de/dav/nexus', full: true, hint: 'Nextcloud: https://…/remote.php/dav/files/BENUTZER/Ordner. Fehlt der Ordner, legt Nexus ihn an.' }} value={form.url} onChange={set} />
            <Field field={{ key: 'user', label: 'Benutzername' }} value={form.user} onChange={set} />
            <Field field={{ key: 'pass', label: 'Passwort', type: 'password', placeholder: secretPh(saved.hasPass && form.url === saved.url) }} value={form.pass} onChange={set} />
          </div>
          <label className="check"><input type="checkbox" checked={form.verifyTls} onChange={(e) => set('verifyTls', e.target.checked)} /> Zertifikat prüfen (bei selbst erstellten Zertifikaten ausschalten)</label>
        </>
      ) : (
        <div className="form-grid">
          <Field field={{ key: 'folder', label: 'Ordner im Container', placeholder: data.ownFolder, full: true, hint: `Damit Backups auf einem anderen Gerät landen, bindest du dessen Freigabe in Docker ein, die README zeigt wie. ${data.ownFolder} liegt im Datenordner von Nexus.` }} value={form.folder} onChange={set} />
        </div>
      )}
      <div className="set-rows">
        <ToggleRow title="Verschlüsseln" description="Ohne das Passwort lässt sich das Backup nicht öffnen." value={form.encrypt} onChange={(v) => set('encrypt', v)} />
      </div>
      {form.encrypt ? (
        <div className="form-grid">
          <Field field={{ key: 'password', label: 'Backup-Passwort', type: 'password', placeholder: secretPh(saved.hasPassword), full: true, hint: 'Mindestens 10 Zeichen. Bewahre es außerhalb von Nexus auf, etwa im Passwort-Manager. Ist es weg, kommt niemand mehr an die Backups. Ein neues Passwort gilt nur für künftige Backups.' }} value={form.password} onChange={set} />
        </div>
      ) : <p className="hint warn-text">Im Backup stehen auch die Zugangsdaten deiner Dienste. Wer an die Datei kommt, kann sie lesen.</p>}
      <Result value={result} />
    </SetCard>
  );
}

function Files({ saved, stamp, onRestore }) {
  const { data: list, error, reload, setData } = useLoad(`files ${saved.target} ${saved.folder} ${saved.url} ${saved.user}`, (signal) => api.get('/api/backup/files', signal), [stamp]);
  const [busy, once] = useBusy();
  const remove = once(async (f) => {
    if (!window.confirm(`Backup vom ${dateTime(f.at)} löschen? Das lässt sich nicht rückgängig machen.`)) return;
    try { await api.del(`/api/backup/files/${encodeURIComponent(f.name)}`); setData((l) => l.filter((x) => x.name !== f.name)); toast('Backup gelöscht'); } catch (e) { toast(e.message, true); }
  });
  return (
    <SetCard title="Vorhandene Backups" nav="Backups" description="Was am gespeicherten Ziel liegt.">
      {!list ? <Skeleton error={error} onRetry={reload} /> : !list.length ? <p className="muted">Am Ziel liegt noch kein Backup.</p> : (
        <div className="set-rows">
          {list.map((f) => (
            <SetRow key={f.name} title={dateTime(f.at)} description={`${bytes(f.size)}${f.name.endsWith('.nexusbackup') ? ' · verschlüsselt' : ''}`}>
              <span className="btn-group">
                <button type="button" className="btn sm" onClick={() => onRestore(f)}><RotateCcw size={14} /> Einspielen</button>
                <a className="btn sm icon" href={`/api/backup/files/${encodeURIComponent(f.name)}`} title="Herunterladen" aria-label={`Backup vom ${dateTime(f.at)} herunterladen`}><Download size={14} /></a>
                <button type="button" className="btn sm icon danger" disabled={busy} onClick={() => remove(f)} title="Löschen" aria-label={`Backup vom ${dateTime(f.at)} löschen`}><Trash2 size={14} /></button>
              </span>
            </SetRow>
          ))}
        </div>
      )}
    </SetCard>
  );
}

/** from: { file } just chosen, { name, at } at the target, or { staged } that is already unpacked */
function RestoreDialog({ from, onClose, onRestart }) {
  const [step, setStep] = useState(from.staged ? 'ready' : from.file ? 'upload' : 'read');
  const [staged, setStaged] = useState(from.staged || null);
  const [progress, setProgress] = useState(0);
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, once] = useBusy();
  const started = useRef(false);

  const read = async (typed) => {
    setError(''); setStep('read');
    try {
      setStaged(await api.post('/api/backup/restore/check', { ...(from.name && { name: from.name }), ...(typed && { password: typed }) }));
      setStep('ready');
    } catch (e) {
      setError(e.code === 'password' && !typed ? '' : e.message);
      setStep(e.code === 'password' ? 'password' : 'failed');
    }
  };
  const upload = async () => {
    const fd = new FormData();
    fd.append('file', from.file);
    try {
      const r = await uploadWithProgress('/api/backup/restore/upload', fd, setProgress);
      if (r.encrypted) setStep('password'); else await read();
    } catch (e) { setError(e.message); setStep('failed'); }
  };
  useEffect(() => {
    if (started.current || from.staged) return;
    started.current = true;
    if (from.file) upload(); else read();
  }, []);

  const cancel = () => { api.del('/api/backup/restore').catch(() => {}).then(() => onClose()); };
  const apply = once(async () => {
    setError('');
    try { await api.post('/api/backup/restore/apply'); onRestart(); } catch (e) { setError(e.message); }
  });
  const working = step === 'upload' || step === 'read';
  return (
    <Modal title="Backup einspielen" onClose={working ? undefined : cancel} asks={false}
      footer={<><div className="spacer" />
        <button type="button" className="btn" onClick={cancel} disabled={working || busy}>Abbrechen</button>
        {step === 'password' && <button type="button" className="btn primary" onClick={() => read(password)} disabled={!password}>Weiter</button>}
        {step === 'ready' && <button type="button" className="btn danger" onClick={apply} disabled={busy}>Jetzt einspielen</button>}</>}>
      <div className="stack">
        {error && <div className="error-box">{error}</div>}
        {step === 'upload' && <><p>Die Datei wird hochgeladen.</p><Bar value={progress * 100} /></>}
        {step === 'read' && <p role="status">Das Backup wird entpackt und geprüft. Bei großen Backups dauert das einige Minuten.</p>}
        {step === 'password' && (
          <form onSubmit={(e) => { e.preventDefault(); if (password) read(password); }}>
            <label className="field"><span>Backup-Passwort</span><input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="off" autoFocus />
              <small className="hint">Das Passwort, das beim Anlegen dieses Backups galt.</small></label>
          </form>
        )}
        {step === 'ready' && staged && (
          <>
            <dl className="bk-facts">
              <dt>Stand</dt><dd>{dateTime(staged.created)}</dd>
              <dt>Version</dt><dd>{staged.version}</dd>
              <dt>Konten</dt><dd>{staged.users.join(', ')}</dd>
              <dt>Inhalt</dt><dd>{counted(staged.files, 'Datei', 'Dateien')}, {bytes(staged.bytes)}</dd>
            </dl>
            <p>Nexus ersetzt damit <strong>alle</strong> Daten durch diesen Stand. Was danach dazukam, fehlt dann. Nexus startet neu, und alle müssen sich wieder anmelden, mit den Passwörtern von damals.</p>
            <p className="hint">Den jetzigen Stand hebt Nexus 14 Tage auf. So lange kannst du hier zurückwechseln.</p>
          </>
        )}
      </div>
    </Modal>
  );
}

function Restarting() {
  const [late, setLate] = useState(false);
  useEffect(() => {
    let stop = false;
    let down = false;
    const begin = Date.now();
    const ask = async () => {
      let ok = false;
      try { ok = (await fetch('/api/health', { cache: 'no-store' })).ok; } catch {}
      if (stop) return;
      if (!ok) down = true;
      // a restart that was too quick to be seen
      if (ok && (down || Date.now() - begin > 15000)) { window.location.assign('/settings/backup'); return; }
      if (Date.now() - begin > 180000) setLate(true);
      setTimeout(ask, 1000);
    };
    const first = setTimeout(ask, 1000);
    return () => { stop = true; clearTimeout(first); };
  }, []);
  return (
    <Modal title="Nexus startet neu" asks={false}>
      <p role="status">Der gewählte Stand wird eingesetzt. Lass diese Seite offen, danach kommst du zur Anmeldung.</p>
      {late && <p className="error-box">Das dauert länger als üblich. Sieh auf dem Server nach, ob der Container läuft: <code>docker compose ps</code> und <code>docker compose logs</code>.</p>}
    </Modal>
  );
}

function Restore({ data, setData, onRestore, onRestart }) {
  const [busy, once] = useBusy();
  const input = useRef(null);
  const { befores, restored } = data;
  const back = once(async (b) => {
    if (!window.confirm(`Zum Stand vom ${dateTime(b.at)} zurückwechseln? Alles, was seitdem dazukam, fehlt dann. Nexus startet dabei neu.`)) return;
    try { await api.post(`/api/backup/before/${encodeURIComponent(b.name)}/restore`); onRestart(); } catch (e) { toast(e.message, true); }
  });
  const drop = once(async (b) => {
    if (!window.confirm(`Den alten Stand vom ${dateTime(b.at)} endgültig löschen?`)) return;
    try { setData(await api.del(`/api/backup/before/${encodeURIComponent(b.name)}`)); } catch (e) { toast(e.message, true); }
  });
  return (
    <SetCard title="Einspielen" description="Holt den Stand eines Backups zurück. Du siehst vorher, was darin ist, und bestätigst erst dann."
      actions={<><div className="spacer" /><button type="button" className="btn" onClick={() => input.current.click()} disabled={!!data.running}><Upload size={15} /> Backup-Datei auswählen</button></>}>
      <input ref={input} type="file" accept=".nexusbackup,.gz,application/gzip,application/octet-stream" hidden onChange={(e) => { const [file] = e.target.files; e.target.value = ''; if (file) onRestore({ file }); }} />
      {restored && (restored.ok
        ? <p className="muted">Zuletzt eingespielt am {dateTime(restored.at)}{restored.undo ? ' (zurückgewechselt)' : restored.created ? `, Stand vom ${dateTime(restored.created)}` : ''}.</p>
        : <div className="error-box">Das Einspielen am {dateTime(restored.at)} hat nicht geklappt, es gilt weiter der bisherige Stand. {restored.error}</div>)}
      {!restored && !befores.length && <p className="muted">Backups vom gespeicherten Ziel spielst du oben in der Liste ein, andere wählst du hier als Datei aus.</p>}
      {befores.length > 0 && (
        <div className="set-rows">
          {befores.map((b) => (
            <SetRow key={b.name} title={`Stand vom ${dateTime(b.at)}`} description="Vor dem Einspielen. Wird nach 14 Tagen gelöscht.">
              <span className="btn-group">
                <button type="button" className="btn sm" disabled={busy || !!data.running} onClick={() => back(b)}><RotateCcw size={14} /> Zurückwechseln</button>
                <button type="button" className="btn sm icon danger" disabled={busy} onClick={() => drop(b)} title="Löschen" aria-label={`Stand vom ${dateTime(b.at)} löschen`}><Trash2 size={14} /></button>
              </span>
            </SetRow>
          ))}
        </div>
      )}
    </SetCard>
  );
}

export default function BackupSettings({ onState }) {
  const [fast, setFast] = useState(false);
  const { data, setData, error, reload } = usePolled((signal) => api.get('/api/backup/state', signal), fast ? 2000 : 30000, [fast]);
  const [form, setForm] = useState(null);
  const [restore, setRestore] = useState(null);
  const [restarting, setRestarting] = useState(false);
  const running = !!data?.running;
  useEffect(() => { setFast(running); }, [running]);
  useEffect(() => { if (data && !form) setForm(formOf(data.settings)); }, [data]);
  const { enabled, target } = data?.settings || {};
  const { lastOk, error: failed } = data?.state || {};
  useEffect(() => { if (data) onState({ enabled, target, lastOk, error: failed, next: data.next }); }, [enabled, target, lastOk, failed]);

  if (!data || !form) return <Skeleton lines={6} error={error} onRetry={reload} />;
  const dirty = JSON.stringify(form) !== JSON.stringify(formOf(data.settings));
  return (
    <>
      <Now data={data} setData={setData} dirty={dirty} />
      <Plan data={data} form={form} setForm={setForm} onSaved={(next) => { setData(next); setForm(formOf(next.settings)); }} />
      <Files saved={data.settings} stamp={lastOk} onRestore={(f) => setRestore({ name: f.name, at: f.at })} />
      <Restore data={data} setData={setData} onRestore={setRestore} onRestart={() => setRestarting(true)} />
      <SetCard title="Nur Datenbanken" nav="Datenbanken" description="Ein kleines Archiv ohne hochgeladene Dateien und Bilder, unverschlüsselt und mit den gespeicherten Zugangsdaten. Es lässt sich nur von Hand zurückspielen, siehe README."
        actions={<><div className="spacer" /><a className="btn" href="/api/backup"><Download size={15} /> Datenbanken herunterladen</a></>} />
      {createPortal(
        <>
          {restore && !restarting && <RestoreDialog from={restore} onClose={() => { setRestore(null); reload(); }} onRestart={() => setRestarting(true)} />}
          {restarting && <Restarting />}
        </>,
        document.body,
      )}
    </>
  );
}
