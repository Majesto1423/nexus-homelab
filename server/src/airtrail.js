import { Agent, request } from 'undici';
import { getSetting } from './db.js';
import { HttpError, trimSlashes } from './util.js';

// AirTrail (self-hosted flight log), public API v1 with a personal API key.
// The portal talks to it server-side only; the browser just gets links to the AirTrail web UI.

export const AIRTRAIL_DEFAULTS = { url: '', publicUrl: '', apiKey: '', verifyTls: false };

// scopes the travel tab uses; the key may have more
export const NEEDED_SCOPES = ['profile.read', 'flight.read.own', 'flight.create.own', 'reference_data.read'];
export const OPTIONAL_SCOPES = ['stats.read'];

const agents = {
  strict: new Agent({ connect: { rejectUnauthorized: true } }),
  insecure: new Agent({ connect: { rejectUnauthorized: false } }),
};

function config() {
  return getSetting('airtrail', AIRTRAIL_DEFAULTS);
}

export function isConfigured(c = config()) {
  return Boolean(c.url && c.apiKey);
}

export function webUrl() {
  const c = config();
  return trimSlashes((c.publicUrl || c.url || '').trim());
}

const base = (c) => trimSlashes(c.url.trim()).replace(/\/api(\/v1)?$/, '');

async function call(path, { method = 'GET', body, override } = {}) {
  const c = override || config();
  if (!isConfigured(c)) {
    const err = new HttpError(400, 'AirTrail ist noch nicht eingerichtet. Bitte unter Einstellungen → AirTrail eintragen.');
    err.code = 'not_configured';
    throw err;
  }
  let res;
  try {
    res = await request(`${base(c)}/api/v1${path}`, {
      method,
      headers: {
        authorization: `Bearer ${c.apiKey.trim()}`,
        accept: 'application/json',
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      dispatcher: c.verifyTls ? agents.strict : agents.insecure,
      headersTimeout: 15000,
      bodyTimeout: 30000,
    });
  } catch (e) {
    throw new HttpError(502, `AirTrail nicht erreichbar: ${e.code || e.message}`);
  }
  if (res.statusCode === 204) {
    await res.body.dump();
    return null;
  }
  const raw = await res.body.text().catch(() => '');
  let json = null;
  try { json = raw ? JSON.parse(raw) : null; } catch { /* not json */ }
  if (res.statusCode >= 400) {
    const e = json?.error;
    if (res.statusCode === 401) throw new HttpError(502, 'AirTrail lehnt den API-Schlüssel ab (401).');
    if (res.statusCode === 403) throw new HttpError(502, `Dem API-Schlüssel fehlen Rechte (403)${e?.message ? `: ${e.message}` : ''}.`);
    if (res.statusCode === 422 && Array.isArray(e?.details) && e.details.length) {
      const detail = e.details.slice(0, 3).map((d) => [d.path || d.field, d.message].filter(Boolean).join(': ')).join('; ');
      throw new HttpError(400, `AirTrail: ${detail || e.message}`);
    }
    throw new HttpError(502, `AirTrail-Fehler ${res.statusCode}: ${String(e?.message || raw).slice(0, 200)}`);
  }
  if (json == null) throw new HttpError(502, 'AirTrail hat keine gültige Antwort geschickt');
  return json;
}

export async function testConnection(override) {
  const me = (await call('/me', { override })).data;
  const scopes = me?.credential?.scopes || [];
  return {
    user: me?.displayName || me?.username || '',
    missing: NEEDED_SCOPES.filter((s) => !scopes.includes(s)),
    missingOptional: OPTIONAL_SCOPES.filter((s) => !scopes.includes(s)),
  };
}

let meCache = null;
async function me() {
  const key = config().apiKey;
  if (meCache?.key === key && meCache.at > Date.now() - 10 * 60000) return meCache.data;
  const data = (await call('/me')).data;
  meCache = { key, data, at: Date.now() };
  return data;
}

const airport = (a) => (a ? {
  id: a.id,
  iata: a.iata || null,
  icao: a.icao || null,
  code: a.iata || a.icao || '',
  name: a.name,
  city: a.municipality || null,
  country: a.country || null,
  lat: a.latitude ?? a.lat ?? null,
  lng: a.longitude ?? a.lon ?? null,
  tz: a.timezone || null,
} : null);

// an instant → wall-clock date and time at the airport, for display next to the portal's own bookings
export function localParts(iso, tz) {
  const ms = Date.parse(iso || '');
  if (Number.isNaN(ms)) return null;
  try {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
      timeZone: tz || 'UTC', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
    }).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
    return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` };
  } catch {
    return null;
  }
}

function flight(f) {
  const p = f.passengers?.[0] || {};
  const departure = f.departure || f.departureScheduled || null;
  const arrival = f.arrival || f.arrivalScheduled || null;
  return {
    id: f.id,
    date: f.date,
    departure,
    arrival,
    dep: localParts(departure, f.from?.timezone),
    arr: localParts(arrival, f.to?.timezone),
    flightNumber: f.flightNumber || null,
    from: airport(f.from),
    to: airport(f.to),
    airline: f.airline ? { name: f.airline.name, iata: f.airline.iata || null } : null,
    aircraft: f.aircraft?.name || null,
    seat: p.seatNumber || null,
    seatClass: p.seatClass || null,
    note: f.note || null,
  };
}

// flights between two dates (inclusive); the API sorts by date descending, so paging stops once it is past `from`
export async function flightsBetween(from, to) {
  const out = [];
  let cursor = null;
  for (let page = 0; page < 50; page++) {
    const r = await call(`/flights?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
    const list = Array.isArray(r.data) ? r.data : [];
    for (const f of list) if (f.date >= from && f.date <= to) out.push(flight(f));
    cursor = r.page?.nextCursor;
    if (!cursor || !list.length || list[list.length - 1].date < from) break;
  }
  return out.sort((a, b) => `${a.date}${a.departure || ''}`.localeCompare(`${b.date}${b.departure || ''}`));
}

export async function searchAirports(q) {
  const r = await call(`/airports?query=${encodeURIComponent(q)}`);
  return (r.data || []).filter((a) => a.type !== 'closed').slice(0, 12).map(airport);
}

export async function getFlight(id) {
  return flight((await call(`/flights/${Number(id)}`)).data);
}

async function airportById(id) {
  return airport((await call(`/airports/${Number(id)}`)).data);
}

// null for a figure AirTrail does not send (any more)
export async function stats() {
  const { data } = await call('/stats');
  const s = Object.fromEntries(['flights', 'distanceKm', 'durationSeconds', 'airports'].map((k) => [k, Number.isFinite(data?.[k]) ? data[k] : null]));
  if (Object.values(s).every((v) => v === null)) throw new HttpError(502, 'AirTrail hat keine Zahlen geschickt');
  return s;
}

// "LH 232", "LH232", "4U 123" → airline IATA + flight number
const FLIGHT_NO = /^([A-Z0-9]{2})\s?(\d{1,4}[A-Z]?)$/i;

async function airlineFor(flightNumber) {
  const m = FLIGHT_NO.exec(String(flightNumber || '').trim());
  if (!m || !/[A-Z]/i.test(m[1])) return null;
  try {
    const r = await call(`/airlines?query=${encodeURIComponent(m[1])}`);
    const hit = (r.data || []).find((a) => (a.iata || '').toUpperCase() === m[1].toUpperCase());
    return hit?.id ?? null;
  } catch {
    return null; // without the airline the flight is still worth saving
  }
}

// local wall-clock time at an airport → ISO 8601 with that airport's UTC offset
function offsetMinutes(utcMs, tz) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(utcMs)).map((p) => [p.type, p.value]));
  const asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  return Math.round((asUtc - utcMs) / 60000);
}

export function zonedIso(date, time, tz) {
  if (!date || !time) return null;
  const [y, mo, d] = date.split('-').map(Number);
  const [h, mi] = time.split(':').map(Number);
  const wall = Date.UTC(y, mo - 1, d, h, mi);
  let off = 0;
  try {
    off = offsetMinutes(wall, tz);
    off = offsetMinutes(wall - off * 60000, tz); // second pass for days when the clocks change
  } catch {
    off = 0; // unknown time zone: treat as UTC rather than failing
  }
  const sign = off < 0 ? '-' : '+';
  const abs = Math.abs(off);
  return `${date}T${time}:00${sign}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`;
}

const SEATS = ['window', 'aisle', 'middle', 'other'];
const CLASSES = ['economy', 'economy+', 'business', 'first', 'private'];
const REASONS = ['leisure', 'business', 'crew', 'other'];
const opt = (v, list) => (list.includes(v) ? v : null);

// b: a trip booking (kind flight), body: { fromId, toId, seat, seatNumber, seatClass, flightReason, flightNumber }
export async function createFromBooking(b, trip, body) {
  if (!b.start_date) throw new HttpError(400, 'Bitte zuerst das Abflugdatum in der Buchung eintragen');
  const fromId = Number(body.fromId);
  const toId = Number(body.toId);
  if (!(fromId > 0) || !(toId > 0)) throw new HttpError(400, 'Bitte Abflug- und Zielflughafen auswählen');
  if (fromId === toId) throw new HttpError(400, 'Abflug- und Zielflughafen sind gleich');
  const [from, to, profile] = await Promise.all([airportById(fromId), airportById(toId), me()]);
  const flightNumber = String(body.flightNumber ?? '').trim().slice(0, 20) || null;
  const input = {
    date: b.start_date,
    departure: b.start_time ? zonedIso(b.start_date, b.start_time, from.tz) : null,
    arrival: b.end_time ? zonedIso(b.end_date || b.start_date, b.end_time, to.tz) : null,
    flightNumber,
    airlineId: await airlineFor(flightNumber),
    note: [`Reise: ${trip.title}`, b.booking_ref && `Buchung ${b.booking_ref}`].filter(Boolean).join(' · ').slice(0, 500),
    fromId,
    toId,
    passengers: [{
      userId: profile.id,
      seat: opt(body.seat, SEATS),
      seatNumber: String(body.seatNumber ?? '').trim().slice(0, 20) || null,
      seatClass: opt(body.seatClass, CLASSES),
      flightReason: opt(body.flightReason, REASONS) || 'leisure',
    }],
  };
  if (input.departure && input.arrival && Date.parse(input.arrival) <= Date.parse(input.departure)) {
    throw new HttpError(400, 'Die Ankunft liegt vor dem Abflug. Bitte Datum und Uhrzeit der Ankunft in der Buchung prüfen.');
  }
  const r = await call('/flights', { method: 'POST', body: input });
  const id = Number(r.data?.id);
  if (!id) throw new HttpError(502, 'AirTrail hat keine Flug-ID zurückgegeben');
  return { id, from, to };
}
