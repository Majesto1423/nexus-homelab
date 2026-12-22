import fs from 'node:fs';
import path from 'node:path';
import { db, filesRoot, getSetting, SHARED_FILES_DIR, SHARED_FOLDER } from './db.js';
import { stripTags } from './html.js';
import { isConfigured, overview } from './proxmox.js';
import { moduleOn, urlFilter } from './modules.js';

// Everything the portal knows about, in one shape, for the global search and the cross-references.
// Relations are derived, not stored: same IP or hostname, the same inventory item, a switch port, or a mention in a doc.

// one Proxmox overview shared by all requests for a short while
let pveCache = { at: 0, value: null };
export async function pveOverview() {
  if (!isConfigured() || !moduleOn('proxmox')) return null;
  if (Date.now() - pveCache.at < 30000) return pveCache.value;
  try {
    pveCache = { at: Date.now(), value: await overview() };
  } catch {
    pveCache = { at: Date.now(), value: null };
  }
  return pveCache.value;
}

export function hostOf(url) {
  try { return new URL(url).hostname.replace(/^\[|\]$/g, '').toLowerCase(); } catch { return ''; }
}
export const isIp = (h) => /^(?:\d{1,3}\.){3}\d{1,3}$/.test(h);
// "jellyfin.lan" and "jellyfin" name the same machine
export const shortName = (h) => String(h || '').toLowerCase().split('.')[0];

function docText(html) {
  return stripTags(html, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
}

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// tables of modules; a missing one is skipped
const rowsOf = (sql) => { try { return db.prepare(sql).all(); } catch { return []; } };
const dayName = (iso) => new Date(`${iso}T00:00:00`).toLocaleDateString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric' });

export async function entities() {
  const out = [];
  const add = (e) => out.push({ ips: [], names: [], ...e });

  for (const s of db.prepare('SELECT * FROM services').all()) {
    const hosts = [hostOf(s.url), hostOf(s.check_target?.includes('://') ? s.check_target : `http://${s.check_target || ''}`)].filter(Boolean);
    add({
      type: 'service', id: s.id, title: s.name, sub: [s.category, s.url?.replace(/^https?:\/\//, '')].filter(Boolean).join(' · '),
      url: `/services/${s.id}`, status: s.paused ? 'paused' : s.status,
      ips: hosts.filter(isIp), names: [s.name, ...hosts.filter((h) => !isIp(h)).map(shortName)],
      text: [s.name, s.url, s.category, s.check_target].filter(Boolean).join(' '),
    });
  }

  const pve = await pveOverview();
  const meta = getSetting('proxmox_meta', {});
  if (pve) {
    const host = hostOf(getSetting('proxmox', { url: '' }).url);
    for (const n of pve.nodes) {
      const ips = [...new Set([n.ip, n.local && isIp(host) ? host : null].filter(Boolean))];
      add({
        type: 'node', id: n.node, title: n.node, sub: `Proxmox-Node · ${n.guests} VMs & Container${pve.cluster ? ` · Cluster ${pve.cluster}` : ''}`,
        url: `/proxmox?node=${encodeURIComponent(n.node)}`, status: n.online ? 'running' : 'stopped',
        ips, names: [n.node, ...(n.local && host && !isIp(host) ? [shortName(host)] : [])],
        inventory: meta.nodes?.[n.node] ?? (n.node === pve.node ? meta.inventory_id : null) ?? null,
        text: `${n.node} proxmox ${ips.join(' ')}`,
      });
    }
    for (const g of pve.guests) {
      const ips = pve.ips?.[g.vmid] || [];
      add({
        type: 'guest', id: `${g.type}/${g.vmid}`, title: g.name, sub: `${g.type === 'qemu' ? 'VM' : 'Container'} ${g.vmid} · ${g.node}${ips[0] ? ` · ${ips[0]}` : ''}`,
        url: `/proxmox/${g.type}/${g.vmid}`, status: g.status, ips, names: [g.name], node: g.node,
        text: [g.name, g.vmid, g.tags, g.node, ...ips].join(' '),
      });
    }
  }

  for (const d of db.prepare('SELECT * FROM net_devices').all()) {
    add({
      type: 'netdevice', id: d.id, title: d.hostname, sub: [d.kind, d.ip, d.mac].filter(Boolean).join(' · '),
      url: `/network/${d.id}`, status: d.status,
      ips: d.ip ? [d.ip.trim()] : [], names: [d.hostname], inventory: d.inventory_id, switchDevice: d.switch_device, switchPort: d.switch_port,
      text: [d.hostname, d.ip, d.mac, d.kind, d.location, d.notes].filter(Boolean).join(' '),
    });
  }

  const racks = new Map(db.prepare('SELECT * FROM racks').all().map((r) => [r.id, r]));
  for (const r of racks.values()) {
    add({ type: 'rack', id: r.id, title: r.name, sub: `Serverschrank · ${r.units} HE${r.location ? ` · ${r.location}` : ''}`, url: `/rack?rack=${r.id}`, text: [r.name, r.location, r.notes].filter(Boolean).join(' ') });
  }
  for (const d of db.prepare('SELECT * FROM rack_devices').all()) {
    const rack = racks.get(d.rack_id);
    add({
      type: 'rackdevice', id: d.id, title: d.name,
      sub: `${rack?.name || 'Rack'} · HE ${d.position}${d.height > 1 ? `–${d.position + d.height - 1}` : ''}${d.ip ? ` · ${d.ip}` : ''}`,
      url: `/rack?device=${d.id}`, ips: d.ip && isIp(d.ip.trim()) ? [d.ip.trim()] : [], names: [d.name, ...(d.ip && !isIp(d.ip.trim()) ? [shortName(d.ip)] : [])],
      inventory: d.inventory_id, text: [d.name, d.ip, d.model, d.notes, d.ports].filter(Boolean).join(' '),
    });
  }

  for (const i of db.prepare('SELECT * FROM inventory').all()) {
    add({
      type: 'inventory', id: i.id, title: i.name, sub: [i.manufacturer, i.model, i.location].filter(Boolean).join(' · ') || i.category || 'Inventar',
      url: `/inventory?q=${encodeURIComponent(i.name)}`, names: [i.name], inventory: i.id,
      text: [i.name, i.manufacturer, i.model, i.serial, i.location, i.category, i.notes].filter(Boolean).join(' '),
    });
  }

  for (const d of db.prepare('SELECT id, title, folder, content, updated_at FROM docs').all()) {
    const text = docText(d.content);
    add({ type: 'doc', id: d.id, title: d.title, sub: d.folder || 'Ohne Ordner', url: `/docs/${d.id}`, body: text, text: `${d.title} ${d.folder || ''} ${text}` });
  }

  const MEDIA_STATUS = { watching: 'Schaue ich', planned: 'Geplant', paused: 'Pausiert', done: 'Gesehen', dropped: 'Abgebrochen' };
  for (const m of db.prepare('SELECT id, kind, title, original_title, year, status FROM media').all()) {
    add({
      type: m.kind === 'tv' ? 'series' : 'movie', id: m.id, title: m.title,
      sub: [m.kind === 'tv' ? 'Serie' : 'Film', m.year, MEDIA_STATUS[m.status]].filter(Boolean).join(' · '),
      url: `/media/${m.id}`, text: [m.title, m.original_title, m.year].filter(Boolean).join(' '),
    });
  }
  const GAME_STATUS = { playing: 'Spiele ich', planned: 'Geplant', paused: 'Pausiert', done: 'Durchgespielt', dropped: 'Abgebrochen' };
  for (const g of rowsOf('SELECT id, title, year, status, franchise FROM games')) {
    add({
      type: 'game', id: g.id, title: g.title, sub: ['Spiel', g.year, GAME_STATUS[g.status]].filter(Boolean).join(' · '),
      url: `/games/${g.id}`, text: [g.title, g.year, g.franchise].filter(Boolean).join(' '),
    });
  }
  for (const t of rowsOf('SELECT id, title, destination, start_date, end_date, notes FROM trips')) {
    const d = (iso) => new Date(`${iso}T00:00:00`).toLocaleDateString('de-DE');
    add({
      type: 'trip', id: t.id, title: t.title, sub: [t.destination, `${d(t.start_date)} – ${d(t.end_date)}`].filter(Boolean).join(' · '),
      url: `/travel/${t.id}`, text: [t.title, t.destination, t.notes].filter(Boolean).join(' '),
    });
  }
  for (const j of rowsOf('SELECT date, title, content, work, work_content FROM journal_entries')) {
    const strip = (h) => stripTags(h, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
    const day = dayName(j.date);
    const body = [strip(j.content), j.work ? strip(j.work_content) : ''].filter(Boolean).join(' ');
    add({
      type: 'journal', id: j.date, title: j.title || `Tagebuch ${day}`, sub: [day, j.work ? 'mit Arbeit' : null].filter(Boolean).join(' · '),
      url: `/journal/${j.date}`, text: [j.title, body].filter(Boolean).join(' '), body,
    });
  }
  for (const r of rowsOf('SELECT id, title, tags, description FROM recipes')) {
    let tags = [];
    try { tags = JSON.parse(r.tags || '[]'); } catch {}
    add({ type: 'recipe', id: r.id, title: r.title, sub: ['Rezept', ...tags.slice(0, 3)].join(' · '), url: `/food/recipes/${r.id}`, text: [r.title, tags.join(' '), r.description].filter(Boolean).join(' ') });
  }
  for (const w of rowsOf("SELECT id, title, shop, price, currency, category, note, status FROM wishes WHERE status != 'dropped'")) {
    const price = w.price != null ? w.price.toLocaleString('de-DE', { style: 'currency', currency: w.currency || 'EUR' }) : null;
    add({
      type: 'wish', id: w.id, title: w.title, sub: [w.status === 'bought' ? 'Gekauft' : 'Wunsch', price, w.shop].filter(Boolean).join(' · '),
      url: `/wishlist?wish=${w.id}`, text: [w.title, w.shop, w.category, w.note].filter(Boolean).join(' '),
    });
  }
  // planner: open tasks (with what they are linked to) and events
  for (const t of rowsOf('SELECT t.id, t.title, t.notes, t.due_date, t.due_time, t.link_type, t.link_id, l.name AS list FROM tasks t JOIN task_lists l ON l.id = t.list_id WHERE t.done_at IS NULL')) {
    add({
      type: 'task', id: t.id, title: t.title, sub: ['Aufgabe', t.list, t.due_date ? `fällig ${dayName(t.due_date)}${t.due_time ? ` ${t.due_time}` : ''}` : null].filter(Boolean).join(' · '),
      url: `/planner/tasks?task=${t.id}`, text: [t.title, t.notes].filter(Boolean).join(' '), link: t.link_type ? `${t.link_type}:${t.link_id}` : null,
    });
  }
  for (const e of rowsOf('SELECT id, title, start_date, start_time, location, notes FROM events')) {
    add({
      type: 'event', id: e.id, title: e.title, sub: ['Termin', `${dayName(e.start_date)}${e.start_time ? ` ${e.start_time}` : ''}`, e.location].filter(Boolean).join(' · '),
      url: `/planner/calendar?event=${e.id}&date=${e.start_date}`, text: [e.title, e.location, e.notes].filter(Boolean).join(' '),
    });
  }
  for (const l of rowsOf('SELECT id, title, sender, category, letter_date, received_date, due_date, status, notes, ocr_text FROM letters')) {
    const day = l.letter_date || l.received_date;
    add({
      type: 'letter', id: l.id, title: l.title,
      sub: ['Brief', l.sender, day ? dayName(day) : null, l.due_date && l.status !== 'done' ? `Frist ${dayName(l.due_date)}` : null].filter(Boolean).join(' · '),
      url: `/docs/briefe/${l.id}`, names: [l.sender].filter(Boolean),
      body: l.ocr_text || l.notes || '', text: [l.title, l.sender, l.category, l.notes, l.ocr_text].filter(Boolean).join(' '),
    });
  }
  return out.filter(urlFilter());
}

// ---------- Search ----------

function filesMatching(q, limit = 8) {
  const hits = [];
  let seen = 0;
  const walk = (dir, rel) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (++seen > 5000 || hits.length >= limit) return;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.name.toLowerCase().includes(q)) {
        hits.push(e.isDirectory()
          ? { type: 'folder', id: r, title: e.name, sub: rel ? `/${rel}` : 'Dateien', url: `/files/${r.split('/').map(encodeURIComponent).join('/')}` }
          : { type: 'file', id: r, title: e.name, sub: rel ? `/${rel}` : 'Dateien', url: `/files/${rel ? `${rel.split('/').map(encodeURIComponent).join('/')}` : ''}?open=${encodeURIComponent(e.name)}` });
      }
      if (e.isDirectory()) walk(path.join(dir, e.name), r);
    }
  };
  try { walk(filesRoot(), ''); } catch {}
  try { walk(SHARED_FILES_DIR, SHARED_FOLDER); } catch {}
  return hits;
}

function snippet(text, q) {
  const i = text.toLowerCase().indexOf(q);
  if (i < 0) return null;
  const start = Math.max(0, i - 50);
  return `${start ? '…' : ''}${text.slice(start, i + q.length + 70).trim()}${i + q.length + 70 < text.length ? '…' : ''}`;
}

// Only for the search. As cross-references they would be noise: a document that mentions „Rewe“ has nothing to do with
// every purchase there. `often`: the same name comes back all the time, so only the newest ones are shown.
const MEAL = { breakfast: 'Frühstück', lunch: 'Mittagessen', dinner: 'Abendessen', snack: 'Snack', drink: 'Getränk' };
const NEWEST = 5;
const euro = (n) => n.toLocaleString('de-DE', { style: 'currency', currency: 'EUR' });
const line = (...parts) => parts.filter(Boolean).join(' · ');
function onlySearched() {
  return [
    ...rowsOf('SELECT id, title, updated_at FROM drawings').map((d) => ({
      type: 'drawing', id: d.id, title: d.title, url: `/draw/${d.id}`,
      sub: () => line('Zeichnung', d.updated_at && `geändert ${new Date(d.updated_at).toLocaleDateString('de-DE')}`),
    })),
    ...rowsOf('SELECT p.id, p.date, p.meal, p.title, p.note, r.title AS recipe FROM meal_plan p LEFT JOIN recipes r ON r.id = p.recipe_id ORDER BY p.date DESC').map((m) => ({
      type: 'meal', id: m.id, title: m.recipe || m.title || 'Essen', url: `/food?date=${m.date}`, text: m.note, often: true,
      sub: () => line('Wochenplan', MEAL[m.meal], dayName(m.date)),
    })),
    ...rowsOf('SELECT id, date, meal, title, place FROM journal_meals ORDER BY date DESC').map((m) => ({
      type: 'eaten', id: m.id, title: m.title || m.place || 'Mahlzeit', url: `/journal/${m.date}`, text: m.place, often: true,
      sub: () => line('Gegessen', MEAL[m.meal], m.title && m.place, dayName(m.date)),
    })),
    ...rowsOf('SELECT id, date, amount, category, payee, note FROM fin_transactions ORDER BY date DESC, id DESC').map((t) => ({
      type: 'expense', id: t.id, title: t.payee || t.note || t.category || 'Ausgabe', url: `/finance/transactions?month=${t.date.slice(0, 7)}&tx=${t.id}`, often: true,
      text: line(t.category, t.note, t.amount.toFixed(2).replace('.', ',')), sub: () => line(euro(t.amount), t.category, dayName(t.date)),
    })),
  ].filter(urlFilter());
}

export async function search(query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return [];
  const words = q.split(/\s+/);
  const scored = [];
  const found = {};
  for (const e of [...await entities(), ...onlySearched()]) {
    const title = e.title.toLowerCase();
    const hay = (e.text || '').toLowerCase();
    if (!words.every((w) => hay.includes(w) || title.includes(w))) continue;
    if (e.often && (found[e.type] = (found[e.type] || 0) + 1) > NEWEST) continue;
    let score = title === q ? 100 : title.startsWith(q) ? 80 : title.includes(q) ? 60 : 20;
    if (e.ips?.includes(q)) score = 90;
    if (e.often) score -= 25; // behind what exists once and matches almost as well
    const hit = { type: e.type, id: e.id, title: e.title, sub: typeof e.sub === 'function' ? e.sub() : e.sub, url: e.url, status: e.status, score };
    if ((e.type === 'doc' || e.type === 'journal' || e.type === 'letter') && !title.includes(q)) hit.snippet = snippet(e.body, words[0]);
    scored.push(hit);
  }
  if (moduleOn('files')) for (const f of filesMatching(q)) scored.push({ ...f, score: f.title.toLowerCase().startsWith(q) ? 70 : 40 });
  return scored.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title, 'de')).slice(0, 40);
}

// ---------- Cross-references ----------

export async function related(type, id) {
  const all = await entities();
  const self = all.find((e) => e.type === type && String(e.id) === String(id));
  if (!self) return [];
  const out = new Map();
  const link = (e, reason) => {
    if (e === self) return;
    const key = `${e.type}:${e.id}`;
    const prev = out.get(key);
    if (prev) { if (!prev.reasons.includes(reason)) prev.reasons.push(reason); return; }
    out.set(key, { type: e.type, id: e.id, title: e.title, sub: e.sub, url: e.url, status: e.status, reasons: [reason] });
  };

  const names = self.names.filter((n) => n && n.length >= 3).map((n) => n.toLowerCase());
  for (const e of all) {
    if (e === self) continue;
    for (const ip of self.ips) if (e.ips.includes(ip)) link(e, `gleiche IP ${ip}`);
    // hostnames: a service at jellyfin.lan and the VM "jellyfin"
    const theirs = e.names.filter(Boolean).map((n) => n.toLowerCase());
    if (['service', 'guest', 'netdevice', 'rackdevice', 'node'].includes(self.type) && ['service', 'guest', 'netdevice', 'rackdevice', 'node'].includes(e.type)) {
      const shared = names.find((n) => theirs.includes(n) && n.length >= 4);
      if (shared && !(self.type === 'service' && e.type === 'service')) link(e, `gleicher Name „${shared}“`);
    }
    if (self.inventory && e.inventory === self.inventory && e.type !== 'node') link(e, 'gleicher Inventar-Eintrag');
  }

  // planner tasks point at a trip, an inventory item, a service …
  const LINKED = { trip: 'trip', inventory: 'inventory', service: 'service', doc: 'doc', journal: 'journal', letter: 'letter' };
  if (self.type === 'task' && self.link) {
    const [lt, lid] = self.link.split(':');
    const target = all.find((e) => e.type === LINKED[lt] && String(e.id) === lid);
    if (target) link(target, 'verknüpft');
  }
  const mine = new Set(Object.keys(LINKED).filter((k) => LINKED[k] === self.type).map((k) => `${k}:${self.id}`));
  for (const e of all) if (e.type === 'task' && e.link && mine.has(e.link)) link(e, 'Aufgabe dazu');


  // switch ports in the rack
  if (self.type === 'netdevice' && self.switchDevice) {
    const sw = all.find((e) => e.type === 'rackdevice' && e.id === self.switchDevice);
    if (sw) link(sw, `angeschlossen an Port ${self.switchPort + 1}`);
  }
  if (self.type === 'rackdevice') {
    for (const e of all) if (e.type === 'netdevice' && e.switchDevice === self.id) link(e, `an Port ${e.switchPort + 1}`);
  }

  // VMs run on a Proxmox node, and the node may sit in the rack
  const node = self.type === 'guest' && all.find((e) => e.type === 'node' && e.id === self.node);
  if (node) {
    link(node, 'läuft auf diesem Host');
    for (const e of all) if (node.inventory && e.inventory === node.inventory && e !== node) link(e, `Hardware des Hosts ${node.title}`);
  }
  if (self.type === 'node') for (const e of all) if (e.type === 'guest' && e.node === self.id) link(e, 'läuft auf diesem Node');
  for (const n of all) {
    // the rack device or inventory item that is a Proxmox node
    if (n.type === 'node' && n !== self && self.inventory && n.inventory === self.inventory) link(n, 'ist der Proxmox-Host');
  }

  // docs: what a doc mentions, and which docs mention this entity
  if (self.type === 'doc') {
    const body = ` ${self.body} `.toLowerCase();
    for (const e of all) {
      if (['doc', 'rack', 'series', 'movie', 'game'].includes(e.type)) continue;
      for (const ip of e.ips) if (new RegExp(`(^|[^\\d.])${escapeRe(ip)}([^\\d]|$)`).test(body)) link(e, `IP ${ip} erwähnt`);
      const n = e.title.toLowerCase();
      if (n.length >= 4 && new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRe(n)}([^\\p{L}\\p{N}]|$)`, 'u').test(body)) link(e, 'im Text erwähnt');
    }
  } else {
    // docs mentioning this entity by name or IP
    const n = self.title.toLowerCase();
    for (const e of all.filter((x) => x.type === 'doc')) {
      const body = ` ${e.title} ${e.body} `.toLowerCase();
      if (n.length >= 4 && new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRe(n)}([^\\p{L}\\p{N}]|$)`, 'u').test(body)) link(e, 'erwähnt den Namen');
      for (const ip of self.ips) if (new RegExp(`(^|[^\\d.])${escapeRe(ip)}([^\\d]|$)`).test(body)) link(e, `erwähnt ${ip}`);
    }
  }

  const order = ['node', 'guest', 'service', 'rackdevice', 'netdevice', 'inventory', 'doc'];
  return [...out.values()].sort((a, b) => order.indexOf(a.type) - order.indexOf(b.type) || a.title.localeCompare(b.title, 'de'));
}
