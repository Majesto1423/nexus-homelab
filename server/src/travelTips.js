import { HttpError } from './util.js';
import { decodeEntities, stripTags } from './html.js';

const UA = 'Nexus-Homelab-Portal/1.0 (self-hosted travel planner)';
const AA_API = process.env.AA_API_URL || 'https://www.auswaertiges-amt.de/opendata/travelwarning';
const METEO = process.env.OPENMETEO_URL || 'https://api.open-meteo.com/v1/forecast';
const METEO_ARCHIVE = process.env.OPENMETEO_ARCHIVE_URL || 'https://archive-api.open-meteo.com/v1/archive';
export const AA_PAGE = 'https://www.auswaertiges-amt.de/de/ReiseUndSicherheit/reise-und-sicherheitshinweise';

// code: plug types (IEC letters), currency, flags: L = left-hand traffic, V = 100–127 volt, M = mosquitoes (tropics)
const TABLE = `
AT CF EUR|BE CE EUR|BG CF EUR|HR CF EUR|CY G EUR L|CZ CE CZK|DK CEFK DKK|EE CF EUR|FI CF EUR|FR CE EUR|DE CF EUR|GR CF EUR
HU CF HUF|IE G EUR L|IT CFL EUR|LV CF EUR|LT CF EUR|LU CF EUR|MT G EUR L|NL CF EUR|PL CE PLN|PT CF EUR|RO CF RON|SK CE EUR
SI CF EUR|ES CF EUR|SE CF SEK|IS CF ISK|NO CF NOK|LI CJ CHF|CH CJ CHF|GB G GBP L|AL CF ALL|BA CF BAM|ME CF EUR|MK CF MKD
RS CF RSD|XK CF EUR|MD CF MDL|GE CF GEL|AM CF AMD|TR CF TRY|AD CF EUR|MC CEF EUR|SM CFL EUR|VA CFL EUR|UA CF UAH
US AB USD V|CA AB CAD V|MX AB MXN VM|CU ABCL CUP VM|DO AB DOP VM|JM AB JMD VLM|CR AB CRC VM|PA AB PAB VM|BS AB BSD VLM
BB AB BBD VLM|CO AB COP VM|EC AB USD VM|PE AC PEN M|BR CN BRL M|AR CI ARS|CL CL CLP|UY CFIL UYU
JP AB JPY VL|CN ACI CNY|HK G HKD L|TW AB TWD V|KR CF KRW|TH ABCO THB LM|VN ACF VND M|KH ACG KHR M|LA ABCEF LAK M
MY G MYR LM|SG G SGD LM|ID CF IDR LM|PH ABC PHP VM|IN CDM INR LM|LK DGM LKR LM|MV CDGJKL MVR LM|NP CDM NPR LM
AE CDG AED|QA DG QAR|OM CG OMR|JO BCDFGJ JOD|IL CHM ILS|UZ CF UZS|MN CE MNT
EG CF EGP|MA CE MAD|TN CE TND|ZA CDMN ZAR LM|NA DM NAD LM|BW DGM BWP LM|KE G KES LM|TZ DG TZS LM|MU CG MUR LM
SC G SCR LM|CV CF CVE|SN CDEK XOF M|GH DG GHS M|MG CDEJK MGA M|RE CE EUR M
AU I AUD L|NZ I NZD L|FJ I FJD LM`;

const COUNTRIES = Object.fromEntries(TABLE.trim().split(/[|\n]/).map((row) => {
  const [code, plugs, currency, flags = ''] = row.trim().split(/\s+/);
  return [code, { plugs: plugs.split(''), currency, left: flags.includes('L'), lowVolt: flags.includes('V'), mosquito: flags.includes('M') }];
}));

const PERMITS = {
  US: { test: /\bESTA\b/, title: 'ESTA-Genehmigung', reason: 'vor der Reise online beantragen', match: 'esta' },
  GB: { test: /\bETA\b/, title: 'ETA-Genehmigung', reason: 'vor der Reise online beantragen', match: '\\beta\\b|eta-' },
  CA: { test: /\beTA\b/, title: 'eTA-Genehmigung', reason: 'vor der Reise online beantragen', match: '\\beta\\b|eta-' },
  AU: { test: /eVisitor/, title: 'eVisitor-Visum', reason: 'vor der Reise online beantragen', match: 'evisitor|visum' },
  NZ: { test: /NZeTA/, title: 'NZeTA-Genehmigung', reason: 'vor der Reise online beantragen', match: 'nzeta' },
  TH: { test: /Digital Arrival Card/i, title: 'Digital Arrival Card', reason: 'vor der Ankunft online ausfüllen', match: 'arrival card' },
};

export const currencyOf = (cc) => COUNTRIES[String(cc || '').toUpperCase()]?.currency || null;

const EU_EEA = new Set('AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE IS LI NO CH'.split(' '));

const regionName = new Intl.DisplayNames(['de'], { type: 'region' });
const currencyName = new Intl.DisplayNames(['de'], { type: 'currency' });
const flag = (cc) => String.fromCodePoint(...[...cc.toUpperCase()].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65));

const cache = new Map();
async function cached(key, ms, fn) {
  const hit = cache.get(key);
  if (hit && hit.at > Date.now() - ms) return hit.value;
  const value = await fn();
  if (cache.size > 300) cache.clear();
  cache.set(key, { at: Date.now(), value });
  return value;
}

async function getJson(url, what) {
  let res;
  try {
    res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: AbortSignal.timeout(20000) });
  } catch (e) {
    throw new HttpError(502, `${what} nicht erreichbar (${e.name === 'TimeoutError' ? 'Zeitüberschreitung' : e.cause?.code || e.message})`);
  }
  if (!res.ok) throw new HttpError(502, `${what} antwortet mit ${res.status}`);
  return res.json();
}

function plain(html) {
  return decodeEntities(stripTags(String(html || '').replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|li|ul|ol|h\d)>/gi, '\n')))
    .replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{2,}/g, '\n').trim();
}

// index based, no backtracking regex
function section(html, heading) {
  const lower = html.toLowerCase();
  let i = -1;
  for (let from = 0; ;) {
    const h = lower.indexOf('<h3', from);
    if (h < 0) break;
    const close = lower.indexOf('</h3>', h);
    if (close < 0) break;
    if (plain(html.slice(h, close)).toLowerCase() === heading.toLowerCase()) { i = close + 5; break; }
    from = close + 5;
  }
  if (i < 0) return '';
  const next = [lower.indexOf('<h3', i), lower.indexOf('<h2', i)].filter((x) => x >= 0);
  return html.slice(i, next.length ? Math.min(...next) : undefined);
}

const clip = (s, n) => (s.length > n ? `${s.slice(0, s.lastIndexOf(' ', n) > n * 0.7 ? s.lastIndexOf(' ', n) : n)} …` : s);

async function aaInfo(cc) {
  const list = await cached('aa-list', 12 * 3600000, async () => (await getJson(AA_API, 'Auswärtiges Amt')).response || {});
  const entry = Object.entries(list).find(([, v]) => v && v.countryCode === cc);
  if (!entry) return null;
  const [id, meta] = entry;
  const detail = await cached(`aa-${id}`, 12 * 3600000, async () => (await getJson(`${AA_API}/${id}`, 'Auswärtiges Amt')).response?.[id] || {});
  const html = String(detail.content || '');
  const docsHtml = section(html, 'Reisedokumente');
  const docs = [];
  for (let from = 0; ;) {
    const a = docsHtml.indexOf('<li', from);
    if (a < 0) break;
    const b = docsHtml.indexOf('</li>', a);
    if (b < 0) break;
    const t = plain(docsHtml.slice(a, b)).replace(/\n/g, ' ');
    const colon = t.indexOf(':');
    if (colon > 0 && colon < 40) docs.push({ label: t.slice(0, colon).trim(), value: t.slice(colon + 1).trim() });
    from = b + 5;
  }
  const notesAt = docsHtml.indexOf('Anmerkungen');
  const notes = notesAt >= 0 ? plain(docsHtml.slice(notesAt)).replace(/^Anmerkungen:?\s*/, '') : '';
  const visa = plain(section(html, 'Visum'));
  return {
    title: meta.title || detail.title || '',
    warning: Boolean(meta.warning),
    partialWarning: Boolean(meta.partialWarning),
    situationWarning: Boolean(meta.situationWarning || meta.situationPartWarning),
    updated: meta.lastModified ? new Date(meta.lastModified * 1000).toISOString().slice(0, 10) : null,
    docs,
    notes: clip(notes, 900),
    visa: clip(visa, 900),
    text: `${docs.map((d) => `${d.label}: ${d.value}`).join('\n')}\n${notes}\n${visa}`,
  };
}

const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const dayDiff = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);
const DAILY = 'temperature_2m_max,temperature_2m_min,precipitation_sum';

function stats(days) {
  const ok = days.filter((d) => d.max != null && d.min != null);
  if (!ok.length) return null;
  const avg = (k) => Math.round((ok.reduce((s, d) => s + d[k], 0) / ok.length) * 10) / 10;
  return {
    max: avg('max'),
    min: avg('min'),
    hottest: Math.max(...ok.map((d) => d.max)),
    coldest: Math.min(...ok.map((d) => d.min)),
    rainShare: ok.filter((d) => (d.rain ?? 0) >= 1).length / ok.length,
    days: ok.length,
  };
}

const rows = (daily) => (daily?.time || []).map((t, i) => ({ date: t, max: daily.temperature_2m_max?.[i], min: daily.temperature_2m_min?.[i], rain: daily.precipitation_sum?.[i] }));

async function weather(lat, lng, start, end, today) {
  if (lat == null || lng == null) return null;
  const last = end < addDays(start, 20) ? end : addDays(start, 20);
  const pos = `latitude=${lat.toFixed(3)}&longitude=${lng.toFixed(3)}`;
  if (last >= today && dayDiff(today, start) <= 14) {
    const from = start > today ? start : today;
    const to = last < addDays(today, 15) ? last : addDays(today, 15);
    return cached(`fc-${pos}-${from}-${to}`, 3 * 3600000, async () => {
      const j = await getJson(`${METEO}?${pos}&daily=${DAILY}&start_date=${from}&end_date=${to}&timezone=auto`, 'Wetterdienst');
      const s = stats(rows(j.daily));
      return s && { kind: 'forecast', from, to, ...s };
    });
  }
  // the archive lags a few days behind
  const years = [];
  for (let y = Number(today.slice(0, 4)); years.length < 5 && y > 2000; y--) {
    const shift = Number(start.slice(0, 4)) - y;
    const from = `${y}${start.slice(4)}`;
    const to = addDays(from, dayDiff(start, last));
    if (shift > 0 && to < addDays(today, -7) && !from.endsWith('02-29')) years.push({ y, from, to });
  }
  if (!years.length) return null;
  return cached(`hist-${pos}-${start.slice(5)}-${last.slice(5)}`, 7 * 86400000, async () => {
    const all = [];
    for (const { from, to } of years) {
      const j = await getJson(`${METEO_ARCHIVE}?${pos}&daily=${DAILY}&start_date=${from}&end_date=${to}&timezone=auto`, 'Wetterarchiv');
      all.push(...rows(j.daily));
    }
    const s = stats(all);
    return s && { kind: 'typical', from: start, to: last, years: `${years[years.length - 1].y}–${years[0].y}`, ...s };
  });
}

export async function localWeather(lat, lng) {
  if (lat == null || lng == null) return null;
  const pos = `latitude=${Number(lat).toFixed(3)}&longitude=${Number(lng).toFixed(3)}`;
  return cached(`now-${pos}`, 30 * 60000, async () => {
    const j = await getJson(`${METEO}?${pos}&current=temperature_2m,weather_code,is_day&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max&forecast_days=3&timezone=auto`, 'Wetterdienst');
    const d = j.daily || {};
    return {
      offset: j.utc_offset_seconds || 0,
      timezone: j.timezone || null,
      now: j.current ? { temp: j.current.temperature_2m, code: j.current.weather_code, day: j.current.is_day !== 0 } : null,
      days: (d.time || []).map((t, i) => ({ date: t, code: d.weather_code?.[i], max: d.temperature_2m_max?.[i], min: d.temperature_2m_min?.[i], rain: d.precipitation_probability_max?.[i] })),
    };
  });
}

function plugFact(c) {
  const types = c.plugs.join(', ');
  if (c.plugs.includes('F') || c.plugs.includes('E')) return { ok: true, text: `Steckdosen Typ ${types} – deutsche Stecker passen` };
  if (c.plugs.includes('C')) return { ok: false, text: `Steckdosen Typ ${types} – flache Eurostecker passen, Schukostecker (Föhn, Laptop-Netzteil) nicht`, adapter: c.plugs.filter((p) => p !== 'C') };
  return { ok: false, text: `Steckdosen Typ ${types} – Reiseadapter nötig`, adapter: c.plugs };
}

export async function tipsFor(trip, cc, { hasCar = false, today }) {
  const code = String(cc || '').toUpperCase();
  const c = COUNTRIES[code];
  const home = code === 'DE';
  const eu = EU_EEA.has(code);
  const facts = [];
  const suggestions = [];
  const add = (title, category, reason, match, replace) => suggestions.push({ title, category, reason, match: match || title, ...(replace ? { replace } : {}) });

  const [aa, wx] = await Promise.all([
    home ? null : aaInfo(code).catch((e) => ({ error: e.message })),
    weather(trip.lat, trip.lng, trip.start_date, trip.end_date, today).catch((e) => ({ error: e.message })),
  ]);

  if (aa && !aa.error) {
    const id = aa.docs.find((d) => d.label === 'Personalausweis');
    const idOk = id && /^ja/i.test(id.value);
    if (idOk) add('Personalausweis', 'Dokumente', 'reicht für die Einreise', 'personalausweis|reisepass');
    else if (id) add('Reisepass', 'Dokumente', 'Personalausweis reicht nicht', 'reisepass');
    const months = /(\w+) Monate gültig/i.exec(aa.text);
    if (months && !idOk) facts.push({ kind: 'doc', text: `Reisepass muss bei der Einreise noch ${months[1]} Monate gültig sein` });
    // the AA text confirms that the permit is still required; other pages mention them too (Ireland's warns about the
    // UK ETA)
    const permit = PERMITS[code];
    if (permit && permit.test.test(aa.text)) add(permit.title, 'Dokumente', permit.reason, permit.match);
  }
  if (!home) {
    if (eu) add('Krankenversicherungskarte', 'Dokumente', 'gilt als EU-Karte (EHIC)', 'krankenversicherung');
    else add('Auslandskrankenversicherung', 'Dokumente', 'die Kassenkarte gilt hier nicht', 'auslandskranken');
  }
  if (hasCar && !eu && code !== 'GB' && !home) add('Internationaler Führerschein', 'Dokumente', 'für den Mietwagen oft verlangt', 'internationaler führerschein');

  if (c) {
    const plug = plugFact(c);
    facts.push({ kind: 'plug', ok: plug.ok, text: plug.text });
    // a plain "Reiseadapter" on the list may be the wrong one, so adding renames it
    if (plug.adapter) add(`Reiseadapter Typ ${plug.adapter.join('/')}`, 'Technik', 'für deutsche Stecker', `adapter.*typ.*[${plug.adapter.join('')}]`, '^(reise)?adapter$');
    if (c.lowVolt) facts.push({ kind: 'volt', text: '110–127 Volt: Ladegeräte mit „100–240 V“ gehen, Föhn und Glätteisen meist nicht' });
    if (c.currency !== 'EUR') {
      facts.push({ kind: 'money', text: `Währung: ${currencyName.of(c.currency)} (${c.currency})` });
      add('Kreditkarte ohne Auslandsgebühr', 'Dokumente', `bezahlt wird in ${c.currency}`, 'kreditkarte');
    } else if (!home) facts.push({ kind: 'money', text: 'Währung: Euro' });
    if (c.left) facts.push({ kind: 'car', text: hasCar ? 'Linksverkehr – gilt für deinen Mietwagen' : 'Linksverkehr' });
    if (c.mosquito) add('Mückenschutz', 'Hygiene', 'Mücken, teils mit Krankheiten', 'mück|insekt');
  }
  if (!eu && !home) add('eSIM oder Datenpaket', 'Technik', 'kein EU-Roaming', 'esim|datenpaket|sim');

  const w = wx && !wx.error ? wx : null;
  if (w) {
    const wet = `Niederschlag an ${Math.round(w.rainShare * 100)} % der Tage`;
    if (w.max <= 3) {
      if (w.rainShare >= 0.25) add('Wasserfeste Winterschuhe', 'Kleidung', `${wet}, Frost`, 'winterschuh|wasserfest|stiefel');
    } else if (w.max >= 25) {
      if (w.rainShare >= 0.4) add('Leichter Regenschutz', 'Kleidung', `${wet}, meist kurze Schauer`, 'regen|schirm|poncho');
    } else {
      if (w.rainShare >= 0.3) add('Regenjacke', 'Kleidung', wet, 'regenjacke|regen');
      if (w.rainShare >= 0.45) add('Wasserfeste Schuhe', 'Kleidung', 'oft nasse Wege', 'wasserfest');
    }
    if (w.min <= 3) {
      add('Mütze & Handschuhe', 'Kleidung', `nachts um ${Math.round(w.min)} °C`, 'mütze|handschuh');
      add('Warme Jacke', 'Kleidung', 'kalt', 'warme jacke|winterjacke');
    } else if (w.min <= 10) add('Warmer Pullover', 'Kleidung', `abends um ${Math.round(w.min)} °C`, 'pullover|fleece');
    if (w.max >= 25) {
      add('Sonnencreme', 'Hygiene', `tagsüber um ${Math.round(w.max)} °C`, 'sonnencreme');
      add('Sonnenhut', 'Kleidung', 'starke Sonne', 'hut|cap|kappe');
      add('Badesachen', 'Kleidung', 'warm genug', 'bade');
    }
    if (w.max >= 30) add('Leichte Kleidung', 'Kleidung', `bis ${Math.round(w.hottest)} °C`, 'leichte kleidung');
  }

  return {
    country: { code, name: regionName.of(code), flag: flag(code), inTable: Boolean(c), currency: c?.currency || null },
    aa: aa ? (aa.error ? { error: aa.error } : { warning: aa.warning, partialWarning: aa.partialWarning, situationWarning: aa.situationWarning, updated: aa.updated, docs: aa.docs, notes: aa.notes, visa: aa.visa, url: AA_PAGE }) : null,
    facts,
    weather: wx?.error ? { error: wx.error } : wx,
    suggestions,
  };
}
