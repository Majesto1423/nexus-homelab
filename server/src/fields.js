import net from 'node:net';
import { db } from './db.js';
import { normalizeMac } from './netneigh.js';
import { HttpError, isDate, optAmount } from './util.js';

// Checks for the fields of a form. A route lists its fields, { hostname: string('Hostname', 200, 'Bitte einen Hostnamen
// angeben'), ip: ip('IP-Adresse') }: the first text is what a message calls the field, a rule with `missing` is required.

const fail = (message) => { throw new HttpError(400, message); };
const rule = (clean, missing) => ({ clean, missing });

// numbers are fine as text, lists and objects are not
const plain = (v, label, max) => {
  if (typeof v === 'object') fail(`${label} hat das falsche Format`);
  const s = String(v).trim();
  return s.length > max ? fail(`${label}: höchstens ${max.toLocaleString('de-DE')} Zeichen`) : s;
};
const needIp = (s, label) => (net.isIP(s) ? s : fail(`${label}: „${s}“ ist keine gültige IP-Adresse`));

export const string = (label, max = 200, missing) => rule((v) => plain(v, label, max) || null, missing);
export const notes = string('Notizen', 20000);
export const flag = rule((v) => (Number(v) ? 1 : 0));
export const int = (label, min, max) => rule((v) => {
  const n = Number(plain(v, label, 40));
  return Number.isInteger(n) && n >= min && n <= max ? n : fail(`${label} liegt zwischen ${min} und ${max}`);
});
export const oneOf = (label, values) => rule((v) => (values.includes(v) ? v : fail(`${label} ist ungültig`)));
export const day = (label) => rule((v) => (isDate(v) ? v : fail(`${label} ist ungültig`)));
export const amount = (label) => rule((v) => optAmount(v, label));
export const link = (label) => rule((v) => {
  const s = plain(v, label, 2000);
  return /^https?:\/\//i.test(s) && URL.canParse(s) ? s : fail(`${label}: Bitte eine Adresse mit http:// oder https:// angeben`);
});
export const ip = (label) => rule((v) => needIp(plain(v, label, 60), label));
export const splitIps = (v) => String(v || '').split(/[\s,;]+/).filter(Boolean);
export const ips = (label) => rule((v) => { const s = plain(v, label, 500); splitIps(s).forEach((x) => needIp(x, label)); return s; });
// a name may be anything, but 10.0.0.300 is meant as an address
export const host = (label) => rule((v) => { const s = plain(v, label); return /^[\d.]+$/.test(s) ? needIp(s, label) : s; });
export const mac = (label) => rule((v) => {
  const s = plain(v, label, 60);
  return normalizeMac(s) ? s : fail(`${label}: „${s}“ ist keine gültige MAC-Adresse, z. B. aa:bb:cc:dd:ee:ff`);
});
export const inventoryId = rule((v) => {
  const id = Number(v);
  return db.prepare('SELECT 1 FROM inventory WHERE id = ?').get(id) ? id : fail('Diesen Inventar-Eintrag gibt es nicht mehr');
});

/** whether a request gives this field a new value */
export const changed = (v, old, key) => key in v && (Boolean(v[key] && typeof v[key] === 'object') || String(v[key] ?? '') !== String(old?.[key] ?? ''));

/**
 * Checks the fields of a request (`v`, see pick) and puts the cleaned values in their place. `old` is the stored entry:
 * what stays as it is, is not checked, or an entry from the time before these checks could not be edited any more.
 */
export function check(v, rules, old = null) {
  for (const [key, { clean, missing }] of Object.entries(rules)) {
    if (old && !changed(v, old, key)) continue;
    if (v[key] !== null && v[key] !== undefined) v[key] = clean(v[key]);
    if (missing && (v[key] === null || v[key] === undefined)) fail(missing);
  }
}
