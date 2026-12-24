import express from 'express';
import { allUsers, currentUser, db, runAs } from '../db.js';
import { HttpError, isoDay, ownKey, toDb } from '../util.js';
import { amount, changed, check, day, flag, host, int, inventoryId, ips, link, notes, oneOf, splitIps, string } from '../fields.js';
import { plainText } from '../html.js';
import { checkService, hourlyBuckets } from '../monitor.js';
import { maintenanceInfo, normalizeWindows, inMaintenance } from '../maintenance.js';
import { serviceNodeWindow } from '../pvemaint.js';
import { modulesOff } from '../modules.js';
import { dropLinksOf } from '../netplan.js';
import { planById } from '../netplans.js';
import { intToIp, ipToInt, parseCidr, parseRange } from '../ipam.js';
import { checkBase, savedBy } from '../versions.js';
import { TRASH_DAYS } from '../trash.js';
import { adminOnly } from '../access.js';

export const dataRouter = express.Router();

export function pick(body, fields) {
  const out = {};
  for (const f of fields) if (body && f in body) out[f] = toDb(body[f]);
  return out;
}

export function insert(table, values) {
  const keys = Object.keys(values);
  if (!keys.length) throw new HttpError(400, 'Keine Daten');
  const info = db.prepare(`INSERT INTO ${table} (${keys.join(', ')}) VALUES (${keys.map((k) => '@' + k).join(', ')})`).run(values);
  return db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(info.lastInsertRowid);
}

export function update(table, id, values) {
  const keys = Object.keys(values);
  if (keys.length) {
    const info = db.prepare(`UPDATE ${table} SET ${keys.map((k) => `${k} = @${k}`).join(', ')} WHERE id = @id`).run({ ...values, id });
    if (!info.changes) throw new HttpError(404, 'Eintrag nicht gefunden');
  }
  return db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id);
}

function crud(path, table, rules, { orderBy = 'id', beforeUpdate, validate, afterSave, afterDelete } = {}) {
  const fields = Object.keys(rules);
  dataRouter.get(path, (req, res) => res.json(db.prepare(`SELECT * FROM ${table} ORDER BY ${orderBy}`).all()));
  dataRouter.post(path, (req, res) => {
    const v = pick(req.body, fields);
    check(v, rules);
    validate?.(v, null);
    const row = insert(table, v);
    afterSave?.(row);
    res.json(row);
  });
  dataRouter.put(`${path}/:id`, (req, res) => {
    const old = db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(Number(req.params.id));
    if (!old) throw new HttpError(404, 'Eintrag nicht gefunden');
    const v = pick(req.body, fields);
    check(v, rules, old);
    validate?.(v, old);
    beforeUpdate?.(v, old);
    const row = update(table, Number(req.params.id), v);
    afterSave?.(row);
    res.json(row);
  });
  dataRouter.delete(`${path}/:id`, (req, res) => {
    db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(Number(req.params.id));
    afterDelete?.(Number(req.params.id));
    res.json({ ok: true });
  });
}

const BOARD_FIELDS = ['category', 'manufacturer', 'model', 'serial', 'location', 'purchase_date', 'price', 'vendor', 'warranty_until', 'notes', 'image'];
const CUSTOM_TYPES = ['text', 'number', 'date', 'url', 'checkbox', 'textarea'];

function boardRow(b) {
  const list = (j) => { try { const v = JSON.parse(j || '[]'); return Array.isArray(v) ? v : []; } catch { return []; } };
  const count = db.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(price), 0) AS value FROM inventory WHERE board_id = ?').get(b.id);
  return { ...b, categories: list(b.categories), fields: list(b.fields), custom: list(b.custom), count: count.n, value: count.value };
}

function boardValues(body) {
  const name = String(body?.name || '').trim();
  if (!name) throw new HttpError(400, 'Bitte einen Namen angeben');
  if (name.length > 200) throw new HttpError(400, 'Name: höchstens 200 Zeichen');
  const strings = (v) => (Array.isArray(v) ? [...new Set(v.map((x) => String(x).trim()).filter(Boolean))] : []);
  const keys = new Set();
  const custom = (Array.isArray(body.custom) ? body.custom : []).map((f) => {
    const label = String(f?.label || '').trim();
    if (!label) throw new HttpError(400, 'Jedes Zusatzfeld braucht eine Bezeichnung');
    const key = /^c_[a-z0-9]{4,16}$/.test(f.key) ? f.key : `c_${Math.random().toString(36).slice(2, 10)}`;
    if (keys.has(key)) throw new HttpError(400, 'Doppeltes Zusatzfeld');
    keys.add(key);
    return { key, label, type: CUSTOM_TYPES.includes(f.type) ? f.type : 'text' };
  });
  return {
    name,
    icon: String(body.icon || 'package').slice(0, 40),
    categories: JSON.stringify(strings(body.categories)),
    fields: JSON.stringify(strings(body.fields).filter((f) => BOARD_FIELDS.includes(f))),
    custom: JSON.stringify(custom),
    sort: Number.isFinite(Number(body.sort)) ? Number(body.sort) : 0,
  };
}

dataRouter.get('/inventory-boards', (req, res) => {
  res.json(db.prepare('SELECT * FROM inventory_boards ORDER BY sort, id').all().map(boardRow));
});
dataRouter.post('/inventory-boards', (req, res) => {
  const v = boardValues(req.body);
  v.sort = (db.prepare('SELECT MAX(sort) AS m FROM inventory_boards').get().m ?? -1) + 1;
  res.json(boardRow(insert('inventory_boards', v)));
});
dataRouter.put('/inventory-boards/:id', (req, res) => {
  res.json(boardRow(update('inventory_boards', Number(req.params.id), boardValues(req.body))));
});
dataRouter.delete('/inventory-boards/:id', (req, res) => {
  const id = Number(req.params.id);
  const { n } = db.prepare('SELECT COUNT(*) AS n FROM inventory WHERE board_id = ?').get(id);
  if (n) throw new HttpError(409, n === 1 ? 'Das Board enthält noch einen Eintrag. Verschiebe oder lösche ihn zuerst.' : `Das Board enthält noch ${n} Einträge. Verschiebe oder lösche sie zuerst.`);
  if (db.prepare('SELECT COUNT(*) AS n FROM inventory_boards').get().n <= 1) throw new HttpError(400, 'Das letzte Board kann nicht gelöscht werden');
  db.prepare('DELETE FROM inventory_boards WHERE id = ?').run(id);
  res.json({ ok: true });
});

const extraFields = {
  clean(v) {
    if (typeof v === 'object') return JSON.stringify(v);
    try { JSON.parse(v); return v; } catch { throw new HttpError(400, 'Ungültige Zusatzfelder'); }
  },
};
const boardId = {
  missing: 'Bitte ein Board wählen',
  clean(v) {
    const id = Number(v);
    if (!db.prepare('SELECT id FROM inventory_boards WHERE id = ?').get(id)) throw new HttpError(400, 'Unbekanntes Board');
    return id;
  },
};

crud('/inventory', 'inventory',
  {
    name: string('Bezeichnung', 200, 'Bitte eine Bezeichnung angeben'), category: string('Kategorie'), manufacturer: string('Hersteller'), model: string('Modell'),
    serial: string('Seriennummer'), purchase_date: day('Kaufdatum'), price: amount('Preis'), vendor: string('Händler'), warranty_until: day('Garantie bis'),
    location: string('Standort'), notes, image: string('Bild', 2000), board_id: boardId, extra: extraFields,
  },
  {
    orderBy: 'name COLLATE NOCASE',
    beforeUpdate(v, old) {
      if (changed(v, old, 'warranty_until')) v.warranty_notified = 0;
    },
    // wishes are in the personal databases, where a foreign key cannot reach the inventory
    afterDelete(id) {
      for (const user of allUsers()) runAs(user, () => db.prepare('UPDATE wishes SET inventory_id = NULL WHERE inventory_id = ?').run(id));
    },
  });

const cidr = {
  missing: 'Bitte das Netz im Format 192.168.1.0/24 angeben',
  clean(v) {
    const c = parseCidr(v);
    if (!c) throw new HttpError(400, cidr.missing);
    return `${intToIp(c.net)}/${c.bits}`;
  },
};

crud('/subnets', 'subnets', {
  name: string('Name', 200, 'Bitte einen Namen angeben'), cidr, vlan: int('Die VLAN-ID', 0, 4094), gateway: ips('Gateway'), dns: ips('DNS-Server'),
  dhcp_range: string('DHCP-Bereich'), notes, plan_id: string('Netzplan'),
}, {
  orderBy: 'vlan, name',
  validate: (v, old) => {
    const at = { ...old, ...v };
    const c = parseCidr(at.cidr);
    const moved = changed(v, old, 'cidr');
    if (at.dhcp_range && (moved || changed(v, old, 'dhcp_range'))) {
      if (!parseRange(at.dhcp_range)) throw new HttpError(400, 'Den DHCP-Bereich bitte so angeben: 192.168.1.100 – 192.168.1.200');
      if (!parseRange(at.dhcp_range, c)) throw new HttpError(400, `Der DHCP-Bereich liegt nicht im Netz ${at.cidr}`);
    }
    // a /31 or /32 often has its gateway elsewhere, IPv6 addresses are not looked at
    if (c?.bits < 31 && (moved || changed(v, old, 'gateway'))) {
      const outside = splitIps(at.gateway).find((x) => { const n = ipToInt(x); return n !== null && (n < c.net || n >= c.net + c.size); });
      if (outside) throw new HttpError(400, `Das Gateway ${outside} liegt nicht im Netz ${at.cidr}`);
    }
    if ('plan_id' in v) {
      if (v.plan_id === '' || v.plan_id === undefined) v.plan_id = null;
      if (v.plan_id !== null && !planById(v.plan_id)) throw new HttpError(400, 'Diesen Netzplan gibt es nicht mehr');
      if (v.plan_id !== null) v.plan_id = Number(v.plan_id);
    }
  },
});

function portBusy(device, port, ignoreNetDevice) {
  const cable = db.prepare('SELECT id FROM rack_cables WHERE (a_device = @d AND a_port = @p) OR (b_device = @d AND b_port = @p)').get({ d: device, p: port });
  if (cable) return 'ist schon mit einem Kabel belegt';
  const other = db.prepare('SELECT hostname FROM net_devices WHERE switch_device = ? AND switch_port = ? AND id != ?').get(device, port, ignoreNetDevice || 0);
  return other ? `ist schon "${other.hostname}" zugeordnet` : null;
}

export function validateSwitchPort(v, id) {
  if (!('switch_device' in v) && !('switch_port' in v)) return;
  const current = id ? db.prepare('SELECT switch_device, switch_port FROM net_devices WHERE id = ?').get(id) || {} : {};
  const device = 'switch_device' in v ? v.switch_device : current.switch_device;
  if (device === null || device === undefined) {
    v.switch_device = null;
    v.switch_port = null;
    return;
  }
  const dev = db.prepare('SELECT id, name FROM rack_devices WHERE id = ?').get(Number(device));
  if (!dev) throw new HttpError(404, 'Switch nicht gefunden');
  const rawPort = 'switch_port' in v ? v.switch_port : current.switch_port;
  const port = rawPort === null || rawPort === undefined || rawPort === '' ? NaN : Number(rawPort);
  if (!Number.isInteger(port) || port < 0) throw new HttpError(400, 'Bitte einen Port wählen');
  const busy = portBusy(dev.id, port, id);
  if (busy) throw new HttpError(409, `Port ${port + 1} von "${dev.name}" ${busy}`);
  v.switch_device = dev.id;
  v.switch_port = port;
}

const statusCodes = {
  clean(v) {
    const s = String(v).trim();
    if (!/^(\dxx|\d{3}(-\d{3})?)([,;\s]+(\dxx|\d{3}(-\d{3})?))*$/i.test(s)) throw new HttpError(400, 'Den Statuscode bitte so angeben: 200, 2xx oder 200-299, mehrere mit Komma');
    return s;
  },
};
const SERVICE_FIELDS = {
  name: string('Name', 200, 'Bitte einen Namen angeben'), url: link('URL'), category: string('Kategorie'), icon: string('Icon-URL', 2000),
  check_type: oneOf('Der Verfügbarkeits-Check', ['http', 'tcp', 'ping', 'none']), check_target: string('Check-Ziel', 500), expect_status: statusCodes,
  keyword: string('Stichwort', 500), embed: flag, notify: flag, paused: flag, maintenance: { clean: normalizeWindows }, sort: int('Die Reihenfolge', 0, 100000),
};

function withNodeMaintenance(s, now) {
  const info = maintenanceInfo(s, now);
  if (info.in_maintenance || !s.check_type || s.check_type === 'none') return info;
  const w = serviceNodeWindow(s, now);
  return w ? { ...info, in_maintenance: { start: w.start, end: w.end }, maintenance_node: w.node } : info;
}

dataRouter.get('/services', (req, res) => {
  const since = Date.now() - 86400000;
  const uptime = new Map(
    db.prepare('SELECT service_id, AVG(ok) AS up, COUNT(*) AS n FROM service_checks WHERE ts > ? GROUP BY service_id').all(since)
      .map((r) => [r.service_id, r.up])
  );
  const lastFail = new Map(db.prepare('SELECT service_id, MAX(ts) AS ts FROM service_checks WHERE ok = 0 GROUP BY service_id').all()
    .map((r) => [r.service_id, r.ts]));
  const buckets = hourlyBuckets();
  const rows = db.prepare('SELECT * FROM services ORDER BY sort, name COLLATE NOCASE').all();
  const now = Date.now();
  res.json(rows.map((s) => ({
    ...s, ...withNodeMaintenance(s, now), uptime24: uptime.has(s.id) ? uptime.get(s.id) * 100 : null, last_fail: lastFail.get(s.id) ?? null, buckets: buckets(s.id),
  })));
});

const STAT_RANGES = { hour: [3600000, 60000], day: [86400000, 900000], week: [7 * 86400000, 7200000], month: [30 * 86400000, 28800000] };

dataRouter.get('/services/:id/stats', (req, res) => {
  const id = Number(req.params.id);
  const now = Date.now();
  const [span, step] = STAT_RANGES[ownKey(STAT_RANGES, req.query.range) ? req.query.range : 'day'];
  const from = now - span;
  const series = db.prepare(`SELECT CAST((ts - ?) / ? AS INTEGER) AS b, AVG(ok) AS up, AVG(CASE WHEN ok = 1 THEN latency END) AS latency
    FROM service_checks WHERE service_id = ? AND ts > ? GROUP BY b ORDER BY b`).all(from, step, id, from)
    .map((r) => ({ time: Math.round((from + (r.b + 0.5) * step) / 1000), uptime: r.up * 100, latency: r.latency === null ? null : Math.round(r.latency) }));

  const uptimeSince = (ms) => {
    const r = db.prepare('SELECT AVG(ok) AS up, COUNT(*) AS n FROM service_checks WHERE service_id = ? AND ts > ?').get(id, now - ms);
    return r.n ? r.up * 100 : null;
  };
  const lat = db.prepare('SELECT latency FROM service_checks WHERE service_id = ? AND ts > ? AND ok = 1 AND latency IS NOT NULL ORDER BY latency')
    .all(id, now - 86400000).map((r) => r.latency);

  const incidents = [];
  let run = null;
  for (const c of db.prepare('SELECT ts, ok FROM service_checks WHERE service_id = ? ORDER BY ts').iterate(id)) {
    if (!c.ok) {
      run ||= { start: c.ts, n: 0 };
      run.n++;
    } else if (run) {
      if (run.n >= 2) incidents.push({ start: run.start, end: c.ts });
      run = null;
    }
  }
  if (run?.n >= 2) incidents.push({ start: run.start, end: null });

  res.json({
    series,
    uptime: { d1: uptimeSince(86400000), d7: uptimeSince(7 * 86400000), d30: uptimeSince(30 * 86400000) },
    latency: lat.length ? {
      avg: Math.round(lat.reduce((a, b) => a + b, 0) / lat.length),
      p95: lat[Math.min(lat.length - 1, Math.floor(lat.length * 0.95))],
      min: lat[0],
      max: lat[lat.length - 1],
    } : null,
    incidents: incidents.reverse().slice(0, 25),
    incidentCount: incidents.length,
  });
});

dataRouter.post('/services/:id/check', async (req, res, next) => {
  try {
    const s = db.prepare('SELECT * FROM services WHERE id = ?').get(Number(req.params.id));
    if (!s) throw new HttpError(404, 'Dienst nicht gefunden');
    await checkService(s);
    res.json(db.prepare('SELECT * FROM services WHERE id = ?').get(s.id));
  } catch (e) {
    next(e);
  }
});

dataRouter.put('/services/order', (req, res) => {
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(Number).filter(Boolean) : [];
  const set = db.prepare('UPDATE services SET sort = ? WHERE id = ?');
  db.transaction(() => ids.forEach((id, i) => set.run(i, id)))();
  res.json({ ok: true });
});

crud('/services', 'services', SERVICE_FIELDS, {
  beforeUpdate(v) {
    if ('check_type' in v || 'check_target' in v || 'url' in v || 'expect_status' in v || 'keyword' in v) v.status = 'unknown';
    // back from maintenance: start fresh so no stale status triggers an alert
    if ('paused' in v && !v.paused) v.status = 'unknown';
    if ('url' in v || 'check_target' in v || 'check_type' in v) v.cert_checked = null;
  },
});

dataRouter.get('/docs', (req, res) => {
  const rows = db.prepare('SELECT * FROM docs ORDER BY folder, title COLLATE NOCASE').all();
  if (req.query.full === '1') return res.json(rows);
  const terms = String(req.query.q || '').toLowerCase().split(/\s+/).filter(Boolean);
  const list = [];
  for (const { content, ...d } of rows) {
    const text = plainText(content);
    // not LIKE: it only knows upper and lower case of A to Z, „übersicht“ would not find „Übersicht“
    if (terms.length) {
      const hay = `${d.title} ${d.folder || ''} ${text}`.toLowerCase();
      if (!terms.every((t) => hay.includes(t))) continue;
    }
    list.push({ ...d, excerpt: text.slice(0, 220), words: text ? text.split(' ').length : 0, images: (String(content).match(/<img\b/gi) || []).length });
  }
  res.json(list);
});

const docById = (id) => {
  const doc = db.prepare('SELECT * FROM docs WHERE id = ?').get(Number(id));
  if (!doc) throw new HttpError(404, 'Dokument nicht gefunden');
  return doc;
};
const wordsIn = (html) => { const t = plainText(html); return t ? t.split(' ').length : 0; };

dataRouter.get('/docs/trash', (req, res) => {
  const rows = db.prepare('SELECT * FROM shared.docs WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC').all();
  res.json({
    days: TRASH_DAYS, mayPurge: req.user.admin,
    items: rows.map((d) => ({ id: d.id, name: d.title, path: d.folder || '', at: d.deleted_at, by: d.deleted_by, note: `${wordsIn(d.content).toLocaleString('de-DE')} Wörter` })),
  });
});
const inTrash = (id) => {
  const doc = db.prepare('SELECT * FROM shared.docs WHERE id = ? AND deleted_at IS NOT NULL').get(Number(id));
  if (!doc) throw new HttpError(404, 'Das ist nicht mehr im Papierkorb');
  return doc;
};
dataRouter.post('/docs/trash/:id/restore', (req, res) => {
  const { id } = inTrash(req.params.id);
  db.prepare('UPDATE shared.docs SET deleted_at = NULL, deleted_by = NULL WHERE id = ?').run(id);
  res.json({ ok: true, url: `/docs/${id}` });
});
// not for everybody who may edit, or deleting twice would get around the trash
dataRouter.delete('/docs/trash/:id', adminOnly, (req, res) => {
  db.prepare('DELETE FROM shared.docs WHERE id = ?').run(inTrash(req.params.id).id);
  res.json({ ok: true });
});
dataRouter.delete('/docs/trash', adminOnly, (req, res) => {
  res.json({ ok: true, removed: db.prepare('DELETE FROM shared.docs WHERE deleted_at IS NOT NULL').run().changes });
});

dataRouter.get('/docs/:id', (req, res) => res.json(docById(req.params.id)));

const MAX_DOC_VERSIONS = 50;
const DOC_VERSION_EVERY = 10 * 60000;
// Nexus saves while somebody types: one version per ten minutes, and one whenever somebody else goes on writing
function keepDoc(old, always = false) {
  const last = db.prepare('SELECT kept_at FROM doc_versions WHERE doc_id = ? ORDER BY kept_at DESC, id DESC LIMIT 1').get(old.id);
  const now = Date.now();
  if (!always && last && now - last.kept_at < DOC_VERSION_EVERY && old.updated_by === currentUser().username) return;
  if (!plainText(old.content) && !/<img\b/i.test(old.content)) return;
  db.prepare('INSERT INTO shared.doc_versions (doc_id, title, content, saved_at, saved_by, kept_at) VALUES (?, ?, ?, ?, ?, ?)').run(old.id, old.title, old.content, old.updated_at, old.updated_by, now);
  db.prepare('DELETE FROM shared.doc_versions WHERE doc_id = ? AND id NOT IN (SELECT id FROM shared.doc_versions WHERE doc_id = ? ORDER BY kept_at DESC, id DESC LIMIT ?)').run(old.id, old.id, MAX_DOC_VERSIONS);
}

dataRouter.get('/docs/:id/versions', (req, res) => {
  const doc = docById(req.params.id);
  res.json({
    now: { at: doc.updated_at, by: doc.updated_by, words: wordsIn(doc.content) },
    versions: db.prepare('SELECT id, title, content, saved_at, saved_by FROM doc_versions WHERE doc_id = ? ORDER BY kept_at DESC, id DESC').all(doc.id)
      .map((v) => ({ id: v.id, title: v.title, at: v.saved_at, by: v.saved_by, words: wordsIn(v.content) })),
  });
});
const versionOf = (doc, id) => {
  const v = db.prepare('SELECT * FROM doc_versions WHERE doc_id = ? AND id = ?').get(doc.id, Number(id));
  if (!v) throw new HttpError(404, 'Diese Fassung gibt es nicht mehr');
  return v;
};
dataRouter.get('/docs/:id/versions/:version', (req, res) => {
  const v = versionOf(docById(req.params.id), req.params.version);
  res.json({ id: v.id, title: v.title, content: v.content, at: v.saved_at, by: v.saved_by });
});
dataRouter.post('/docs/:id/versions/:version/restore', (req, res) => {
  const doc = docById(req.params.id);
  const v = versionOf(doc, req.params.version);
  res.json(db.transaction(() => {
    keepDoc(doc, true);
    return update('shared.docs', doc.id, { title: v.title, content: v.content, updated_at: Date.now(), updated_by: req.user.username });
  })());
});

const DOC_FIELDS = {
  title: string('Titel', 300),
  folder: string('Ordner', 200),
  content: { clean(v) { if (typeof v !== 'string') throw new HttpError(400, 'Der Text hat das falsche Format'); return v; } },
};

dataRouter.post('/docs', (req, res) => {
  const v = pick(req.body, Object.keys(DOC_FIELDS));
  check(v, DOC_FIELDS);
  const now = Date.now();
  res.json(insert('shared.docs', { title: v.title || 'Neues Dokument', folder: v.folder || '', content: v.content || '', created_at: now, updated_at: now, updated_by: req.user.username }));
});

dataRouter.put('/docs/:id', (req, res) => {
  const old = docById(req.params.id);
  checkBase(`doc:${old.id}`, old.updated_at, req.body);
  const v = pick(req.body, Object.keys(DOC_FIELDS));
  check(v, DOC_FIELDS, old);
  if ('title' in v) v.title ||= 'Ohne Titel';
  for (const k of ['folder', 'content']) if (k in v) v[k] ??= '';
  const doc = db.transaction(() => {
    if (['title', 'content'].some((k) => k in v && v[k] !== old[k])) keepDoc(old);
    return update('shared.docs', old.id, { ...v, updated_at: Date.now(), updated_by: req.user.username });
  })();
  savedBy(`doc:${doc.id}`, doc.updated_at, req.body);
  res.json(doc);
});

dataRouter.delete('/docs/:id', (req, res) => {
  db.prepare('UPDATE shared.docs SET deleted_at = ?, deleted_by = ? WHERE id = ? AND deleted_at IS NULL').run(Date.now(), req.user.username, Number(req.params.id));
  res.json({ ok: true });
});

const RACK_FIELDS = {
  name: string('Name', 200, 'Bitte einen Namen angeben'), units: int('Die Höhe in HE', 1, 60), location: string('Standort'), notes,
};
const DEVICE_FIELDS = {
  name: string('Name', 200, 'Bitte einen Namen angeben'), kind: string('Typ'), model: string('Modell'), port_count: int('Die Anzahl der Ports', 0, 1000),
  position: int('Die unterste HE', 1, 60), height: int('Die Höhe in HE', 1, 60), side: oneOf('Die Montageseite', ['front', 'rear']), full_depth: flag,
  color: string('Farbe', 40), ip: host('IP / Hostname'), ports: string('Notizen zur Verkabelung', 5000), notes, inventory_id: inventoryId,
};

function sidesOf(d) {
  return d.full_depth ? ['front', 'rear'] : [d.side || 'front'];
}

function validatePlacement(rackId, device, ignoreId) {
  const rack = db.prepare('SELECT * FROM racks WHERE id = ?').get(rackId);
  if (!rack) throw new HttpError(404, 'Rack nicht gefunden');
  const pos = Number(device.position);
  const h = Number(device.height);
  if (!Number.isInteger(pos) || !Number.isInteger(h) || h < 1) throw new HttpError(400, 'Ungültige Position oder Höhe');
  if (pos < 1 || pos + h - 1 > rack.units) throw new HttpError(400, `Gerät passt nicht ins Rack (1–${rack.units} HE)`);
  const others = db.prepare('SELECT * FROM rack_devices WHERE rack_id = ? AND id != ?').all(rackId, ignoreId || 0);
  for (const o of others) {
    const sharesSide = sidesOf(o).some((s) => sidesOf(device).includes(s));
    const overlaps = pos <= o.position + o.height - 1 && o.position <= pos + h - 1;
    if (sharesSide && overlaps) throw new HttpError(409, `Platz ist bereits durch "${o.name}" belegt`);
  }
}

dataRouter.get('/racks', (req, res) => {
  const racks = db.prepare('SELECT * FROM racks ORDER BY name COLLATE NOCASE').all();
  const devices = db.prepare('SELECT * FROM rack_devices ORDER BY position').all();
  const cables = db.prepare('SELECT * FROM rack_cables ORDER BY id').all();
  const endpoints = db.prepare('SELECT id, hostname, ip, kind, switch_device, switch_port FROM net_devices WHERE switch_device IS NOT NULL').all();
  const rackOf = new Map(devices.map((d) => [d.id, d.rack_id]));
  res.json(racks.map((r) => ({
    ...r,
    devices: devices.filter((d) => d.rack_id === r.id),
    cables: cables.filter((c) => c.rack_id === r.id),
    endpoints: endpoints.filter((e) => rackOf.get(e.switch_device) === r.id),
  })));
});

dataRouter.post('/racks', (req, res) => {
  const v = pick(req.body, Object.keys(RACK_FIELDS));
  check(v, RACK_FIELDS);
  v.units ??= 24;
  res.json(insert('racks', v));
});

dataRouter.put('/racks/:id', (req, res) => {
  const id = Number(req.params.id);
  const old = db.prepare('SELECT * FROM racks WHERE id = ?').get(id);
  if (!old) throw new HttpError(404, 'Rack nicht gefunden');
  const v = pick(req.body, Object.keys(RACK_FIELDS));
  check(v, RACK_FIELDS, old);
  if ('units' in v) {
    v.units ??= 24;
    const top = db.prepare('SELECT MAX(position + height - 1) AS top FROM rack_devices WHERE rack_id = ?').get(id).top || 0;
    if (top > v.units) throw new HttpError(400, `Es sind Geräte bis HE ${top} eingebaut. Das Rack muss mindestens ${top} HE hoch sein.`);
  }
  res.json(update('racks', id, v));
});

dataRouter.delete('/racks/:id', (req, res) => {
  const inside = db.prepare('SELECT id FROM rack_devices WHERE rack_id = ?').all(Number(req.params.id));
  db.prepare('DELETE FROM racks WHERE id = ?').run(Number(req.params.id));
  for (const d of inside) dropLinksOf(`rack:${d.id}`);
  res.json({ ok: true });
});

dataRouter.post('/racks/:id/devices', (req, res) => {
  const rackId = Number(req.params.id);
  const v = pick(req.body, Object.keys(DEVICE_FIELDS));
  check(v, DEVICE_FIELDS);
  v.height ??= 1;
  validatePlacement(rackId, v);
  res.json(insert('rack_devices', { ...v, rack_id: rackId }));
});

dataRouter.put('/rack-devices/:id', (req, res) => {
  const id = Number(req.params.id);
  const current = db.prepare('SELECT * FROM rack_devices WHERE id = ?').get(id);
  if (!current) throw new HttpError(404, 'Gerät nicht gefunden');
  const v = pick(req.body, Object.keys(DEVICE_FIELDS));
  check(v, DEVICE_FIELDS, current);
  validatePlacement(current.rack_id, { ...current, ...v }, id);
  const portTotal = Number(req.body?.port_total);
  if (Number.isInteger(portTotal) && portTotal >= 0) {
    db.prepare('DELETE FROM rack_cables WHERE (a_device = @id AND a_port >= @n) OR (b_device = @id AND b_port >= @n)').run({ id, n: portTotal });
    db.prepare('UPDATE net_devices SET switch_device = NULL, switch_port = NULL WHERE switch_device = @id AND switch_port >= @n').run({ id, n: portTotal });
  }
  res.json(update('rack_devices', id, v));
});

dataRouter.delete('/rack-devices/:id', (req, res) => {
  db.prepare('UPDATE net_devices SET switch_device = NULL, switch_port = NULL WHERE switch_device = ?').run(Number(req.params.id));
  db.prepare('DELETE FROM rack_devices WHERE id = ?').run(Number(req.params.id));
  dropLinksOf(`rack:${Number(req.params.id)}`);
  res.json({ ok: true });
});

const CABLE_FIELDS = { color: string('Farbe', 40), label: string('Beschriftung') };
const cableText = (body) => {
  const v = pick(body, Object.keys(CABLE_FIELDS));
  check(v, CABLE_FIELDS);
  return v;
};

dataRouter.post('/racks/:id/cables', (req, res) => {
  const rackId = Number(req.params.id);
  const b = req.body || {};
  const ends = [[Number(b.a_device), Number(b.a_port)], [Number(b.b_device), Number(b.b_port)]];
  if (ends.some(([d, p]) => !Number.isInteger(d) || !Number.isInteger(p) || p < 0)) throw new HttpError(400, 'Ungültige Ports');
  if (ends[0][0] === ends[1][0] && ends[0][1] === ends[1][1]) throw new HttpError(400, 'Ein Port kann nicht mit sich selbst verbunden werden');
  for (const [d, p] of ends) {
    const dev = db.prepare('SELECT name FROM rack_devices WHERE id = ? AND rack_id = ?').get(d, rackId);
    if (!dev) throw new HttpError(404, 'Gerät nicht in diesem Rack');
    const busy = portBusy(d, p);
    if (busy) throw new HttpError(409, `Port ${p + 1} von "${dev.name}" ${busy}`);
  }
  res.json(insert('rack_cables', {
    rack_id: rackId, a_device: ends[0][0], a_port: ends[0][1], b_device: ends[1][0], b_port: ends[1][1],
    ...cableText(b),
  }));
});

dataRouter.put('/rack-cables/:id', (req, res) => {
  res.json(update('rack_cables', Number(req.params.id), cableText(req.body)));
});

dataRouter.delete('/rack-cables/:id', (req, res) => {
  db.prepare('DELETE FROM rack_cables WHERE id = ?').run(Number(req.params.id));
  res.json({ ok: true });
});

dataRouter.get('/alerts', (req, res) => {
  const limit = Math.min(Math.max(Math.trunc(Number(req.query.limit)) || 100, 1), 500);
  res.json(db.prepare('SELECT * FROM alerts ORDER BY ts DESC LIMIT ?').all(limit));
});

dataRouter.delete('/alerts', (req, res) => {
  db.prepare('DELETE FROM shared.alerts WHERE user_id = ? OR (user_id IS NULL AND ?)').run(req.user.id, req.user.admin ? 1 : 0);
  res.json({ ok: true });
});

dataRouter.get('/dashboard', (req, res) => {
  const soon = isoDay(new Date(Date.now() + 60 * 86400000));
  const off = new Set(modulesOff());
  res.json({
    services: off.has('services') ? [] : db.prepare('SELECT id, name, url, icon, status, latency, embed, paused, maintenance, check_type, check_target FROM services ORDER BY sort, name COLLATE NOCASE').all()
      .map(({ maintenance, check_type, check_target, ...s }) => ({ ...s, in_maintenance: inMaintenance({ maintenance }) || (!!check_type && check_type !== 'none' && !!serviceNodeWindow({ url: s.url, check_target })) })),
    alerts: db.prepare('SELECT * FROM alerts ORDER BY ts DESC LIMIT 8').all(),
    warranty: off.has('inventory') ? [] : db.prepare("SELECT id, name, warranty_until FROM inventory WHERE warranty_until IS NOT NULL AND warranty_until != '' AND warranty_until <= ? ORDER BY warranty_until LIMIT 8").all(soon),
    network: off.has('network') ? [] : db.prepare(`SELECT id, hostname, ip, kind, status, latency, last_change, may_be_off FROM net_devices
      WHERE monitor IN ('ping', 'snmp', 'unifi') ORDER BY CASE status WHEN 'down' THEN CASE may_be_off WHEN 1 THEN 4 ELSE 0 END WHEN 'warn' THEN 1 WHEN 'unknown' THEN 2 ELSE 3 END, hostname COLLATE NOCASE`).all(),
    counts: {
      docs: off.has('docs') ? 0 : db.prepare('SELECT COUNT(*) AS n FROM docs').get().n,
      inventory: off.has('inventory') ? 0 : db.prepare('SELECT COUNT(*) AS n FROM inventory').get().n,
      devices: off.has('network') ? 0 : db.prepare('SELECT COUNT(*) AS n FROM net_devices').get().n,
      racks: off.has('rack') ? 0 : db.prepare('SELECT COUNT(*) AS n FROM racks').get().n,
    },
  });
});
