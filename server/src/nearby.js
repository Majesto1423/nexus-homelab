import { HttpError, ownKey } from './util.js';

// Nominatim searches by special phrase ("[tourism=museum]") and ranks by importance. Not Overpass: its public instances
// took 30–40 s per query.

const UA = 'Nexus-Homelab-Portal/1.0 (self-hosted travel planner)';
const DAY = 24 * 3600 * 1000;
const PER_PHRASE = 40;
export const FAMOUS = 25;

export const CATEGORIES = {
  sight: [['tourism', 'attraction'], ['tourism', 'museum'], ['tourism', 'viewpoint'], ['historic', 'castle']],
  activity: [['tourism', 'zoo'], ['tourism', 'theme_park'], ['tourism', 'aquarium'], ['amenity', 'theatre'], ['leisure', 'water_park']],
  nature: [['natural', 'beach'], ['leisure', 'park'], ['leisure', 'nature_reserve'], ['waterway', 'waterfall'], ['natural', 'peak']],
  food: [['amenity', 'restaurant'], ['amenity', 'cafe'], ['amenity', 'pub'], ['amenity', 'bar']],
  shopping: [['amenity', 'marketplace'], ['shop', 'mall'], ['shop', 'department_store'], ['shop', 'souvenir']],
};

const TYPE_LABELS = {
  'tourism=attraction': 'Sehenswürdigkeit', 'tourism=museum': 'Museum', 'tourism=viewpoint': 'Aussichtspunkt', 'historic=castle': 'Burg / Schloss',
  'tourism=zoo': 'Zoo', 'tourism=theme_park': 'Freizeitpark', 'tourism=aquarium': 'Aquarium', 'amenity=theatre': 'Theater', 'leisure=water_park': 'Wasserpark',
  'natural=beach': 'Strand', 'leisure=park': 'Park', 'leisure=nature_reserve': 'Naturschutzgebiet', 'waterway=waterfall': 'Wasserfall', 'natural=peak': 'Gipfel',
  'amenity=restaurant': 'Restaurant', 'amenity=cafe': 'Café', 'amenity=pub': 'Pub', 'amenity=bar': 'Bar',
  'amenity=marketplace': 'Markt', 'shop=mall': 'Einkaufszentrum', 'shop=department_store': 'Kaufhaus', 'shop=souvenir': 'Souvenirs',
};

async function getJson(url, what) {
  let r;
  try {
    r = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: AbortSignal.timeout(12000) });
  } catch (e) {
    throw new HttpError(502, `${what} nicht erreichbar (${e.name === 'TimeoutError' ? 'Zeitüberschreitung' : e.cause?.code || e.message})`);
  }
  if (r.status === 404) return null;
  if (!r.ok) throw new HttpError(502, `${what} antwortet mit ${r.status}`);
  return r.json();
}

function cached(map, key, max, fn) {
  const hit = map.get(key);
  if (hit && hit.until > Date.now()) return hit.value;
  const value = fn().catch((e) => { map.delete(key); throw e; });
  if (map.size >= max) map.delete(map.keys().next().value);
  map.set(key, { value, until: Date.now() + DAY });
  return value;
}

const wdCache = new Map();

async function wikidata(qids) {
  const want = [...new Set(qids.filter((q) => /^Q\d{1,12}$/.test(q)))];
  const missing = want.filter((q) => !wdCache.has(q));
  for (let i = 0; i < missing.length; i += 50) {
    const ids = missing.slice(i, i + 50);
    const d = await getJson(`https://www.wikidata.org/w/api.php?action=wbgetentities&format=json&props=sitelinks&ids=${ids.join('|')}`, 'Wikidata').catch(() => null);
    for (const q of ids) {
      const s = d?.entities?.[q]?.sitelinks || {};
      const links = Object.keys(s).filter((k) => /^[a-z_]+wiki$/.test(k) && !['commonswiki', 'specieswiki', 'metawiki', 'wikidatawiki'].includes(k)).length;
      if (wdCache.size > 5000) wdCache.clear();
      wdCache.set(q, { links, de: s.dewiki?.title || null, en: s.enwiki?.title || null });
    }
  }
  return new Map(want.map((q) => [q, wdCache.get(q)]));
}

export function parseBox(q) {
  const n = ['s', 'w', 'n', 'e'].map((k) => Number(q[k]));
  if (n.some((x) => !Number.isFinite(x))) throw new HttpError(400, 'Kartenausschnitt fehlt');
  let [s, w, nn, e] = n;
  if (s > nn) [s, nn] = [nn, s];
  if (Math.abs(s) > 85 || Math.abs(nn) > 85 || Math.abs(w) > 540 || Math.abs(e) > 540) throw new HttpError(400, 'Ungültiger Kartenausschnitt');
  if (nn - s > 1 || e - w > 1.5 || e <= w) throw new HttpError(400, 'Der Kartenausschnitt ist zu groß. Bitte näher heranzoomen.');
  // snap outwards to a 0.02° grid so small pans hit the cache
  const out = (x, f) => Math.round(f(x / 0.02) * 0.02 * 1000) / 1000;
  return { s: out(s, Math.floor), w: out(w, Math.floor), n: out(nn, Math.ceil), e: out(e, Math.ceil) };
}

const wrapLng = (x) => ((((x + 180) % 360) + 360) % 360) - 180;

const osmCache = new Map();

const DAYS = { Mo: 'Mo', Tu: 'Di', We: 'Mi', Th: 'Do', Fr: 'Fr', Sa: 'Sa', Su: 'So', PH: 'Feiertag' };
export const hoursDe = (h) => (h ? String(h).replace(/\b(Mo|Tu|We|Th|Fr|Sa|Su|PH)\b/g, (d) => DAYS[d]).replace(/\boff\b/g, 'geschlossen').replace(/;\s*/g, '; ').replace(/"/g, '') : null);

function shortAddress(a = {}) {
  const street = [a.road || a.pedestrian || a.square, a.house_number].filter(Boolean).join(' ');
  const city = a.city || a.town || a.village || a.municipality || a.suburb;
  return [street, city].filter(Boolean).join(', ') || null;
}

function osmPlace(p, cat) {
  const t = p.extratags || {};
  const type = `${p.category}=${p.type}`;
  const name = String(p.name || '').trim();
  const lat = Number(p.lat);
  const lng = Number(p.lon);
  if (!name || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  const wiki = /^([a-z-]{2,12}):(.+)$/.exec(t.wikipedia || '');
  return {
    id: `${p.osm_type?.[0] || 'x'}${p.osm_id}`,
    cat,
    name,
    type: TYPE_LABELS[type] || null,
    lat,
    lng,
    address: shortAddress(p.address),
    hours: hoursDe(t.opening_hours),
    website: /^https?:\/\//i.test(t.website || t['contact:website'] || '') ? (t.website || t['contact:website']) : null,
    cuisine: t.cuisine ? t.cuisine.split(';').map((x) => x.trim().replace(/_/g, ' ')).join(', ') : null,
    fee: t.fee === 'no' ? 'Eintritt frei' : null,
    qid: /^Q\d+$/.test(t.wikidata || '') ? t.wikidata : null,
    wiki: wiki ? `${wiki[1]}:${wiki[2]}` : null,
    importance: Number(p.importance) || 0,
    osm: p.osm_type && p.osm_id ? `https://www.openstreetmap.org/${p.osm_type}/${p.osm_id}` : null,
  };
}

async function osmCategory(cat, box, nominatim) {
  const phrases = CATEGORIES[cat];
  const view = `${wrapLng(box.w)},${box.n},${wrapLng(box.e)},${box.s}`;
  const found = new Map();
  for (const [k, v] of phrases) {
    const list = await nominatim(`/search?format=jsonv2&addressdetails=1&extratags=1&bounded=1&limit=${PER_PHRASE}&accept-language=de`
      + `&viewbox=${view}&q=${encodeURIComponent(`[${k}=${v}]`)}`);
    for (const p of list || []) {
      // a bracket phrase also matches names ("Zoo GmbH"), so only the asked-for types count
      if (!phrases.some(([a, b]) => p.category === a && p.type === b)) continue;
      const x = osmPlace(p, cat);
      if (!x) continue;
      // the same place is often mapped twice (a node inside a building outline)
      const twin = [...found.values()].find((o) => (x.qid && o.qid === x.qid) || (o.name === x.name && Math.abs(o.lat - x.lat) < 0.002 && Math.abs(o.lng - x.lng) < 0.003));
      if (twin) { if (!twin.qid && x.qid) Object.assign(twin, { qid: x.qid, wiki: x.wiki }); continue; }
      found.set(x.id, x);
    }
  }
  return [...found.values()];
}

const wikiCache = new Map();

// The first group never counts, the second only when the place is well known anyway (Temple Bar is a district, Grafton
// Street a street).
const NEVER = /\b(hauptstadt|gemeinde|kommune|stadt in|stadt im|dorf|village|town in|city in|wahlkreis|unternehmen|firma|company|konzern|bank|ministerium|behörde|botschaft|embassy|verein|club|organisation|organization|partei|bistum|diözese|erzbistum|pfarrei|dekanat|schule|school|gymnasium|hochschule|krankenhaus|klinik|hospital|gefängnis|kaserne|kraftwerk|zeitung|radiosender|fernsehsender|wohngebäude|bürogebäude|bürohaus|geschäftshaus|autobahn|motorway|bahnstrecke|buslinie)\b/i;
const UNLESS_FAMOUS = /\b(bahnhof|haltestelle|u-bahnhof|s-bahnhof|station|straße|strasse|street|road|avenue|allee|platz in|stadtteil|ortsteil|stadtbezirk|bezirk|vorort|suburb|neighbourhood|hotel|flughafen|airport|brücke|bridge|stadion|stadium|brauerei)\b/i;

const guessCat = (d) => {
  const s = String(d || '').toLowerCase();
  if (/(park|garten|garden|strand|beach|berg|gipfel|see\b|lake|insel|island|wald|wasserfall|naturschutz|nationalpark|klippe|cliff|höhle)/.test(s)) return 'nature';
  if (/(theater|theatre|zoo|aquarium|freizeitpark|stadion|stadium|arena|oper\b|opera|konzerthalle|kino)/.test(s)) return 'activity';
  if (/(markt|market|einkaufszentrum|kaufhaus|shopping)/.test(s)) return 'shopping';
  if (/(restaurant|café|cafe|pub\b|bar\b|brauhaus)/.test(s)) return 'food';
  return 'sight';
};

async function wikiNear(box, lang) {
  const lat = (box.s + box.n) / 2;
  const lng = wrapLng((box.w + box.e) / 2);
  const dy = ((box.n - box.s) / 2) * 111320;
  const dx = ((box.e - box.w) / 2) * 111320 * Math.cos((lat * Math.PI) / 180);
  const radius = Math.max(500, Math.min(10000, Math.round(Math.hypot(dx, dy) / 500) * 500));
  const d = await getJson(`https://${lang}.wikipedia.org/w/api.php?action=query&format=json&formatversion=2&generator=geosearch`
    + `&ggscoord=${lat.toFixed(4)}%7C${lng.toFixed(4)}&ggsradius=${radius}&ggslimit=100&prop=coordinates%7Cdescription%7Cpageprops&ppprop=wikibase_item&colimit=max`, 'Wikipedia');
  return (d?.query?.pages || []).map((p) => {
    const c = p.coordinates?.[0];
    if (!c || !Number.isFinite(c.lat) || !Number.isFinite(c.lon)) return null;
    if (c.lat < box.s || c.lat > box.n) return null;
    return { title: p.title, lang, desc: p.description || null, qid: p.pageprops?.wikibase_item || null, lat: c.lat, lng: c.lon };
  }).filter(Boolean);
}

async function wikiCategory(box, destination) {
  let pages = await wikiNear(box, 'de');
  if (pages.length < 15) {
    const en = await wikiNear(box, 'en').catch(() => []);
    const have = new Set(pages.map((p) => p.qid).filter(Boolean));
    pages = pages.concat(en.filter((p) => !p.qid || !have.has(p.qid)));
  }
  const dest = String(destination || '').trim().toLowerCase();
  pages = pages.filter((p) => !NEVER.test(`${p.desc || ''} ${p.title}`) && p.title.toLowerCase() !== dest);
  const wd = await wikidata(pages.map((p) => p.qid).filter(Boolean));
  return pages
    .filter((p) => (wd.get(p.qid)?.links || 0) >= FAMOUS || !UNLESS_FAMOUS.test(`${p.desc || ''} ${p.title}`))
    .map((p) => ({
      id: `wp:${p.qid || `${p.lang}:${p.title}`}`,
      cat: 'wiki',
      kind: guessCat(`${p.desc} ${p.title}`),
      name: p.title.replace(/\s+\([^)]*\)$/, ''),
      type: p.desc,
      lat: p.lat,
      lng: p.lng,
      qid: p.qid,
      wiki: `${p.lang}:${p.title}`,
      langs: wd.get(p.qid)?.links || 0,
    }))
    .sort((a, b) => b.langs - a.langs)
    .slice(0, 40);
}

export async function nearby(cat, box, { nominatim, destination }) {
  const key = `${cat}|${box.s},${box.w},${box.n},${box.e}|${cat === 'wiki' ? destination || '' : ''}`;
  return cached(osmCache, key, 300, async () => {
    if (cat === 'wiki') return wikiCategory(box, destination);
    if (!ownKey(CATEGORIES, cat)) throw new HttpError(400, 'Unbekannte Kategorie');
    const list = await osmCategory(cat, box, nominatim);
    const wd = await wikidata(list.map((x) => x.qid).filter(Boolean));
    for (const x of list) x.langs = wd.get(x.qid)?.links || 0;
    return list.sort((a, b) => b.importance - a.importance);
  });
}

export async function wikiInfo({ qid, wiki }) {
  const key = `${qid || ''}|${wiki || ''}`;
  return cached(wikiCache, key, 1000, async () => {
    let lang = null;
    let title = null;
    if (qid && /^Q\d{1,12}$/.test(qid)) {
      const w = (await wikidata([qid])).get(qid);
      if (w?.de) [lang, title] = ['de', w.de];
      else if (w?.en) [lang, title] = ['en', w.en];
    }
    const m = /^([a-z-]{2,12}):(.{1,300})$/.exec(wiki || '');
    if (!title && m) [lang, title] = [m[1], m[2]];
    if (!title) return null;
    const d = await getJson(`https://${lang}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title.replace(/ /g, '_'))}`, 'Wikipedia');
    if (!d || d.type === 'disambiguation') return null;
    return {
      title: d.title,
      lang,
      extract: d.extract ? String(d.extract).slice(0, 900) : null,
      thumb: /^https:\/\//.test(d.thumbnail?.source || '') ? d.thumbnail.source : null,
      url: d.content_urls?.desktop?.page || `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, '_'))}`,
    };
  });
}
