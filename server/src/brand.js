import path from 'node:path';
import express from 'express';
import { adminOnly } from './access.js';
import { record } from './audit.js';
import { IMAGES_DIR, getSetting, setSetting } from './db.js';
import { HttpError, ah, text } from './util.js';

// Own name and logo, and what a company must not use for free: Open-Meteo and the IMDb ratings are for non-commercial
// use only.
const DEFAULTS = { name: '', logo: '', company: false, meteoKey: '' };
const config = () => getSetting('branding', DEFAULTS);

export const brandName = () => config().name || 'Nexus';
export const isCompany = () => Boolean(config().company);
/** also for the sign-in page, so without anything that is nobody's business */
export function brandInfo() {
  const c = config();
  return { name: c.name || null, logo: c.logo ? `/api/auth/logo?${path.basename(c.logo).slice(0, 8)}` : null, company: Boolean(c.company), weather: !c.company || Boolean(c.meteoKey) };
}

const LOGO = /^\/api\/images\/([0-9a-f]{24}\.(?:png|jpg|webp|svg|gif))$/;
export function sendLogo(req, res) {
  const file = LOGO.exec(config().logo)?.[1];
  if (!file) return res.status(404).json({ error: 'Kein Logo' });
  return res.sendFile(path.join(IMAGES_DIR, file), { headers: { 'Cache-Control': 'public, max-age=86400', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "sandbox; default-src 'none'; style-src 'unsafe-inline'" } });
}

const METEO = {
  forecast: process.env.OPENMETEO_URL || 'https://api.open-meteo.com/v1/forecast',
  archive: process.env.OPENMETEO_ARCHIVE_URL || 'https://archive-api.open-meteo.com/v1/archive',
  search: 'https://geocoding-api.open-meteo.com/v1/search',
};
const METEO_PAID = {
  forecast: 'https://customer-api.open-meteo.com/v1/forecast', archive: 'https://customer-archive-api.open-meteo.com/v1/archive', search: 'https://customer-geocoding-api.open-meteo.com/v1/search',
};
export function meteoUrl(what, query) {
  const { company, meteoKey } = config();
  const params = new URLSearchParams(query);
  if (!meteoKey) {
    if (company) throw Object.assign(new HttpError(400, 'Wetterdaten brauchen in einer Firma einen Schlüssel von Open-Meteo (Einstellungen → Name & Firma)'), { code: 'not_configured' });
    return `${METEO[what]}?${params}`;
  }
  params.set('apikey', meteoKey);
  return `${METEO_PAID[what]}?${params}`;
}

const shown = () => { const { meteoKey, ...c } = config(); return { ...c, hasKey: Boolean(meteoKey) }; };

export const brandRouter = express.Router();
brandRouter.use('/settings/branding', adminOnly);
brandRouter.get('/settings/branding', (req, res) => res.json(shown()));
brandRouter.put('/settings/branding', ah(async (req, res) => {
  const b = req.body || {};
  const old = config();
  const logo = 'logo' in b ? b.logo || '' : old.logo;
  if (logo && (typeof logo !== 'string' || !LOGO.test(logo))) throw new HttpError(400, 'Lade das Logo als Bild hoch');
  const c = {
    name: 'name' in b ? text(b.name, 40) || '' : old.name, logo, company: 'company' in b ? Boolean(b.company) : old.company,
    meteoKey: b.meteoKey === null ? '' : b.meteoKey ? String(b.meteoKey).trim().slice(0, 200) : old.meteoKey,
  };
  if (c.meteoKey !== old.meteoKey && c.meteoKey) {
    const r = await fetch(`${METEO_PAID.forecast}?latitude=52&longitude=13&current=temperature_2m&apikey=${encodeURIComponent(c.meteoKey)}`, { signal: AbortSignal.timeout(10000) }).catch(() => null);
    if (r && [400, 401, 403].includes(r.status)) throw new HttpError(400, 'Open-Meteo lehnt diesen Schlüssel ab');
  }
  setSetting('branding', c);
  const say = (v) => (v ? 'an' : 'aus');
  const detail = [
    ...(old.name !== c.name ? [{ f: 'Name', a: old.name, b: c.name }] : []), ...(old.logo !== c.logo ? [{ f: 'Logo' }] : []),
    ...(old.company !== c.company ? [{ f: 'Nutzung in einer Firma', a: say(old.company), b: say(c.company) }] : []), ...(old.meteoKey !== c.meteoKey ? [{ f: 'Schlüssel von Open-Meteo' }] : []),
  ];
  if (detail.length) record('settings', 'Einstellungen geändert', 'Name & Firma', detail);
  res.json({ ...shown(), brand: brandInfo() });
}));
