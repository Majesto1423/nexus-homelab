import { useRef, useState } from 'react';
import { Trash2, Upload } from 'lucide-react';
import { Link } from 'react-router-dom';
import { api, uploadImage } from '../api.js';
import { setBrand } from '../brand.js';
import { MAX_WIDTH, uploadSignature } from '../signature.js';
import { Field, Skeleton, toast, useBusy, useLoad } from './ui.jsx';
import { Pill, Result, SetCard, SetRow, ToggleRow, secretPh } from './settingsUi.jsx';

const PICTURES = 'image/png,image/svg+xml,image/webp,image/jpeg';
const picked = (use) => (e) => { const [f] = e.target.files; e.target.value = ''; if (f) use(f); };

const LICENCES = [
  ['Open-Meteo (Wetter)', 'Kostenlos nur für nicht-kommerzielle Nutzung. Mit einem Schlüssel aus einem bezahlten Tarif auch in Firmen erlaubt.'],
  ['IMDb (Bewertungen)', 'Die freien Datensätze sind nur für den privaten Gebrauch. In einer Firma lädt Nexus sie nicht.'],
  ['TMDB (Filme & Serien)', 'Der kostenlose Schlüssel gilt nur für nicht-kommerzielle Nutzung. Firmen brauchen eine Vereinbarung mit TMDB, sonst bleibt das Modul besser aus.'],
  ['IGDB (Spiele)', 'Kostenlos nur für nicht-kommerzielle Nutzung. Firmen fragen bei IGDB nach einer Partnerschaft.'],
];

function Signature({ data, put, busy, once }) {
  const [width, setWidth] = useState(null);
  const [own, setOwn] = useState(MAX_WIDTH);
  const file = useRef(null);
  const max = Math.min(MAX_WIDTH, own);
  const shown = Math.min(width ?? data.signatureWidth, max);
  const setPicture = once(async (f) => {
    try { await put(f ? await uploadSignature(f) : { signature: null }); setWidth(null); toast(f ? 'Signatur gespeichert' : 'Signatur entfernt'); } catch (e) { toast(e.message, true); }
  });
  const save = once(async () => { try { await put({ signatureWidth: shown }); setWidth(null); toast('Gespeichert'); } catch (e) { toast(e.message, true); } });
  return (
    <SetCard title="E-Mail-Signatur" nav="Signatur" description={<>Dieses Bild steht als Unterschrift unter jeder E-Mail, die Nexus verschickt. Eine Test-E-Mail schickst du unter <Link to="/settings/email">E-Mail (SMTP)</Link>.</>}
      actions={data.signature && <><div className="spacer" /><button type="button" className="btn primary" onClick={save} disabled={busy || width === null || shown === data.signatureWidth}>Speichern</button></>}>
      <div className="set-rows">
        <SetRow title="Bild" description="PNG, JPG, WebP oder SVG. Durchsichtige Stellen werden weiß, damit dunkle Schrift auch in dunklen Mailprogrammen lesbar bleibt.">
          <span className="btn-group">
            <button type="button" className="btn sm" onClick={() => file.current.click()} disabled={busy}><Upload size={14} /> {data.signature ? 'Ändern' : 'Hochladen'}</button>
            {data.signature && <button type="button" className="btn sm icon danger" onClick={() => setPicture(null)} disabled={busy} title="Signatur entfernen" aria-label="Signatur entfernen"><Trash2 size={14} /></button>}
            <input ref={file} type="file" accept={PICTURES} hidden onChange={picked(setPicture)} />
          </span>
        </SetRow>
        {data.signature && (
          <SetRow title="Breite" description="Am Handy höchstens so breit wie der Bildschirm.">
            <span className="ap-slider br-width">
              <input type="range" min={Math.min(40, max)} max={max} value={shown} onChange={(e) => setWidth(Number(e.target.value))} aria-label="Breite der Signatur" />
              <span>{shown} px</span>
            </span>
          </SetRow>
        )}
      </div>
      {data.signature && (
        <figure className="br-mail">
          <figcaption>Vorschau</figcaption>
          <div>
            <p>„NAS“ ist wieder erreichbar</p>
            <img src={data.signature} alt="Deine Signatur" style={{ width: shown }} onLoad={(e) => setOwn(e.currentTarget.naturalWidth)} />
          </div>
        </figure>
      )}
    </SetCard>
  );
}

export default function BrandSettings() {
  const { data, setData, error, reload } = useLoad('branding', (signal) => api.get('/api/settings/branding', signal));
  const [name, setName] = useState(null);
  const [key, setKey] = useState('');
  const [result, setResult] = useState(null);
  const [busy, once] = useBusy();
  const file = useRef(null);

  if (!data) return <Skeleton lines={5} error={error} onRetry={reload} />;
  const put = async (patch) => {
    const r = await api.put('/api/settings/branding', patch);
    setData(r);
    setBrand(r.brand);
    return r;
  };
  const save = once(async () => { try { await put({ name }); setName(null); toast('Gespeichert'); } catch (e) { toast(e.message, true); } });
  const setLogo = once(async (f) => { try { await put({ logo: f ? await uploadImage(f, 600) : null }); toast(f ? 'Logo gespeichert' : 'Logo entfernt'); } catch (e) { toast(e.message, true); } });
  const setCompany = once(async (company) => { setResult(null); try { await put({ company }); } catch (e) { toast(e.message, true); } });
  const saveKey = once(async (meteoKey) => {
    setResult(null);
    try { await put({ meteoKey }); setKey(''); setResult({ ok: true, text: meteoKey ? 'Gespeichert. Das Wetter kommt jetzt über den bezahlten Zugang.' : 'Schlüssel entfernt.' }); } catch (e) { setResult({ ok: false, text: e.message }); }
  });
  return (
    <>
      <SetCard title="Name und Logo" nav="Name" description="Beides steht in der Seitenleiste, auf der Anmeldeseite und im Browser-Tab, der Name auch in E-Mails und Push-Nachrichten."
        actions={<><div className="spacer" /><button type="button" className="btn primary" onClick={save} disabled={busy || name === null || name.trim() === data.name}>Speichern</button></>}>
        <Field field={{ key: 'name', label: 'Name', placeholder: 'Nexus', full: true, hint: 'Leer lassen für „Nexus“' }} value={name ?? data.name} onChange={(_, v) => setName(v)} />
        <div className="set-rows">
          <SetRow title="Logo" description="PNG, SVG, WebP oder JPG, am besten mit durchsichtigem Hintergrund. Auch wer nicht angemeldet ist, sieht es.">
            <span className="btn-group br-logo">
              {data.logo && <img className="brand-own" src={data.logo} alt="Aktuelles Logo" />}
              <button type="button" className="btn sm" onClick={() => file.current.click()} disabled={busy}><Upload size={14} /> {data.logo ? 'Ändern' : 'Hochladen'}</button>
              {data.logo && <button type="button" className="btn sm icon danger" onClick={() => setLogo(null)} disabled={busy} title="Logo entfernen" aria-label="Logo entfernen"><Trash2 size={14} /></button>}
            </span>
          </SetRow>
        </div>
        <input ref={file} type="file" accept={PICTURES} hidden onChange={picked(setLogo)} />
      </SetCard>
      <Signature data={data} put={put} busy={busy} once={once} />
      <SetCard title="Nutzung in einer Firma" nav="Firma" description="Ein Teil der Daten, die Nexus aus dem Internet holt, ist nur für private Nutzung kostenlos.">
        <div className="set-rows">
          <ToggleRow title="Nexus läuft in einer Firma" description="Wetter gibt es dann nur mit eigenem Schlüssel, IMDb-Bewertungen bleiben aus." value={data.company} disabled={busy} onChange={setCompany} />
          <SetRow title="Module" description="Unter Module gibt es die Schnellauswahl „Unternehmen“."><Link className="btn sm" to="/settings/modules">Öffnen</Link></SetRow>
        </div>
      </SetCard>
      <SetCard title="Schlüssel für Open-Meteo" nav="Wetter" status={<Pill info={data.hasKey ? { tone: 'ok', text: 'Eingetragen' } : data.company ? { tone: 'warn', text: 'Fehlt' } : { tone: 'off', text: 'Nicht nötig' }} />}
        description={<>Aus einem bezahlten Tarif von <a href="https://open-meteo.com/en/pricing" target="_blank" rel="noopener noreferrer">Open-Meteo</a>. Privat brauchst du keinen.</>}
        actions={<>{data.hasKey && <button type="button" className="btn ghost danger" onClick={() => saveKey(null)} disabled={busy}>Entfernen</button>}<div className="spacer" />
          <button type="button" className="btn primary" onClick={() => saveKey(key.trim())} disabled={busy || !key.trim()}>Speichern</button></>}>
        <Field field={{ key: 'meteoKey', label: 'API-Schlüssel', type: 'password', placeholder: secretPh(data.hasKey), full: true }} value={key} onChange={(_, v) => setKey(v)} />
        <Result value={result} />
      </SetCard>
      <SetCard title="Was Firmen beachten müssen" nav="Lizenzen" description="Stand Dezember 2026. Maßgeblich sind die Bedingungen der Anbieter.">
        <div className="set-rows">{LICENCES.map(([title, text]) => <SetRow key={title} title={title} description={text} />)}</div>
      </SetCard>
    </>
  );
}
