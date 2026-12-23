import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import express from 'express';
import { spawn } from 'node:child_process';
import { databaseFiles, db, DATA_DIR, getSetting, setSetting, ALERT_DEFAULTS } from '../db.js';
import { adminOnly, isAdmin } from '../access.js';
import { ah, HttpError, isoDay, trimSlashes } from '../util.js';
import { VERSION } from '../updates.js';
import { overview, rrd, guestConfig, guestAction, testConnection, guestInterfaces, nodeHardware, diskSmart, nodeNetwork, resolveNode, nodeName } from '../proxmox.js';
import { backupReport, checkHealth, forgetDisk, healthSummary, ignoreBackup, withDiskHealth } from '../pvehealth.js';
import { setNodeWindows, nodeMaintenance } from '../pvemaint.js';
import { openConsole } from '../console.js';
import { markIntentional } from '../monitor.js';
import { sendMail, SMTP_DEFAULTS, testMessage } from '../mailer.js';
import { sendNtfy, NTFY_DEFAULTS } from '../ntfy.js';
import * as immich from '../immich.js';
import * as airtrail from '../airtrail.js';
import * as spotify from '../spotify.js';
import { search, related } from '../graph.js';
import { HA_DEFAULTS, ha } from './widgets.js';
import { haRestart } from '../halive.js';
import { UNIFI_DEFAULTS, forgetController, syncUnifiNeighbors, unifiConfigs, unifiStatus, unifiTest } from '../unifi.js';
import { createPlan, planById, planList, setPlanUnifi, updatePlan } from '../netplans.js';
import * as media from '../media.js';
import * as jellyfin from '../jellyfin.js';
import * as games from '../games.js';
import { updateInfo } from '../updates.js';

export const systemRouter = express.Router();

// ---------- Proxmox ----------

systemRouter.get('/proxmox/overview', ah(async (req, res) => res.json({ ...(await overview()), health: healthSummary() })));

systemRouter.get('/proxmox/rrd/:type/:vmid?', ah(async (req, res) => {
  res.json(await rrd(req.params.type, req.params.vmid, String(req.query.timeframe || 'hour'), req.query.node ? String(req.query.node) : ''));
}));

systemRouter.get('/proxmox/config/:type/:vmid', ah(async (req, res) => {
  res.json(await guestConfig(req.params.type, req.params.vmid));
}));

systemRouter.get('/proxmox/interfaces/:type/:vmid', ah(async (req, res) => {
  res.json(await guestInterfaces(req.params.type, req.params.vmid));
}));

// which inventory entry is which Proxmox node ({ nodes: { pve1: 12 } }; inventory_id is the
// single link from before clusters were supported and belongs to the default node)
const nodeParam = (req) => (req.query.node ? String(req.query.node) : '');

async function nodeMeta(node) {
  const meta = getSetting('proxmox_meta', {});
  const id = meta.nodes?.[node] ?? (node === await nodeName() ? meta.inventory_id : null);
  return { node, inventory_id: id ?? null };
}

systemRouter.get('/proxmox/meta', ah(async (req, res) => res.json(await nodeMeta(await resolveNode(nodeParam(req))))));
systemRouter.put('/proxmox/meta', ah(async (req, res) => {
  const node = await resolveNode(req.body?.node ? String(req.body.node) : '');
  const id = Number(req.body?.inventory_id) || null;
  const meta = getSetting('proxmox_meta', {});
  const valid = id && db.prepare('SELECT id FROM inventory WHERE id = ?').get(id) ? id : null;
  const defaultNode = await nodeName();
  setSetting('proxmox_meta', {
    nodes: { ...(meta.nodes || {}), [node]: valid },
    // the old single link is moved into the map once the default node is saved
    inventory_id: node === defaultNode ? null : meta.inventory_id ?? null,
  });
  res.json(await nodeMeta(node));
}));

systemRouter.get('/proxmox/hardware', ah(async (req, res) => res.json(withDiskHealth(await nodeHardware(nodeParam(req))))));

systemRouter.get('/proxmox/backups', (req, res) => res.json(backupReport()));
systemRouter.put('/proxmox/backups/:vmid', (req, res) => {
  ignoreBackup(req.params.vmid, !!req.body?.ignored);
  res.json(backupReport());
});
systemRouter.post('/proxmox/health/check', ah(async (req, res) => {
  await checkHealth({ force: true });
  res.json(backupReport());
}));
systemRouter.delete('/proxmox/disks', (req, res) => {
  forgetDisk(req.query.id);
  res.json({ ok: true });
});

systemRouter.get('/proxmox/smart', ah(async (req, res) => res.json(await diskSmart(req.query.disk, nodeParam(req)))));

systemRouter.get('/proxmox/network', ah(async (req, res) => res.json(await nodeNetwork(nodeParam(req)))));

// maintenance windows of a node: no alerts for the node, its guests and the services on them
systemRouter.put('/proxmox/maintenance/:node', ah(async (req, res) => {
  const node = await resolveNode(String(req.params.node));
  setNodeWindows(node, req.body?.maintenance ?? null);
  res.json({ node, ...nodeMaintenance(node) });
}));

systemRouter.post('/proxmox/console/:type/:vmid', ah(async (req, res) => {
  res.json(await openConsole(req.params.type, req.params.vmid, req.user));
}));

systemRouter.post('/proxmox/action/:type/:vmid/:action', ah(async (req, res) => {
  // same check as guestAction(), but before the VMID is remembered
  if (!/^\d+$/.test(req.params.vmid)) throw new HttpError(400, 'Ungültige VMID');
  markIntentional(req.params.vmid);
  res.json({ task: await guestAction(req.params.type, req.params.vmid, req.params.action) });
}));

// ---------- Global search & cross-references ----------

systemRouter.get('/search', ah(async (req, res) => res.json(await search(req.query.q))));
systemRouter.get('/links', ah(async (req, res) => res.json(await related(String(req.query.type || ''), String(req.query.id || '')))));

// ---------- Immich ----------

systemRouter.get('/immich/random', ah(async (req, res) => {
  res.json({ photos: await immich.randomPhotos(req.query.count), webUrl: immich.webUrl(), slideSeconds: immich.slideSeconds() });
}));

systemRouter.get('/immich/library', ah(async (req, res) => {
  const { page, order, type, favorite, person, after, before, q } = req.query;
  res.json({ ...(await immich.library({ page, order, type, favorite: favorite === '1', person, after, before, query: q })), webUrl: immich.webUrl() });
}));

systemRouter.get('/immich/overview', ah(async (req, res) => {
  res.json({ ...(await immich.overview()), webUrl: immich.webUrl() });
}));

systemRouter.get('/immich/asset/:id', ah(async (req, res) => {
  res.json(await immich.asset(req.params.id));
}));

systemRouter.get('/immich/person/:id/thumb', ah(async (req, res) => {
  const upstream = await immich.personThumbnail(req.params.id);
  res.set('Content-Type', upstream.headers['content-type'] || 'image/jpeg');
  res.set('Cache-Control', 'private, max-age=86400');
  for await (const chunk of upstream.body) res.write(chunk);
  res.end();
}));

systemRouter.get('/immich/video/:id', ah(async (req, res) => {
  const upstream = await immich.video(req.params.id, req.headers.range);
  res.status(upstream.statusCode);
  for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges']) {
    if (upstream.headers[h]) res.set(h, upstream.headers[h]);
  }
  res.set('Cache-Control', 'private, max-age=3600');
  // pipeline also stops pulling from Immich when the player seeks or the viewer closes
  await pipeline(upstream.body, res).catch(() => {});
}));

systemRouter.get('/immich/thumb/:id', ah(async (req, res) => {
  const upstream = await immich.thumbnail(req.params.id, req.query.size);
  res.set('Content-Type', upstream.headers['content-type'] || 'image/jpeg');
  res.set('Cache-Control', 'private, max-age=86400');
  for await (const chunk of upstream.body) res.write(chunk);
  res.end();
}));

// ---------- Dashboard layout ----------

systemRouter.get('/dashboard/layout', (req, res) => res.json(getSetting('dashboard', { widgets: [] })));

// version 4 (dashboard redesign 2026-12-17): the list holds exactly the modules on the dashboard, each in one of the
// user's own groups (sections: id + name, in order); the client migrates version 3 layouts on read
const DEFAULT_SECTIONS = [
  { id: 'alltag', label: 'Alltag' }, { id: 'medien', label: 'Medien' }, { id: 'homelab', label: 'Homelab' }, { id: 'allgemein', label: 'Allgemein' },
];
// version 5 (2026-12-21): several boards (Unter-Dashboards), each a grid of 24 columns; a module is a box
// { id, x, y, w, h } in grid units. The client closes gaps and pushes overlaps apart when it reads a board.
const ID_RE = /^[a-z0-9-]{1,40}$/;
const int = (v, lo, hi, d) => (Number.isFinite(+v) ? Math.max(lo, Math.min(hi, Math.round(+v))) : d);
function cleanBoards(list) {
  const ids = new Set();
  return list.slice(0, 20)
    .filter((b) => b && typeof b.id === 'string' && ID_RE.test(b.id) && !ids.has(b.id) && ids.add(b.id))
    .map((b) => {
      const seen = new Set();
      const items = (Array.isArray(b.items) ? b.items.slice(0, 60) : [])
        .filter((w) => w && typeof w.id === 'string' && ID_RE.test(w.id) && !seen.has(w.id) && seen.add(w.id))
        .map((w) => {
          const wd = int(w.w, 1, 24, 6);
          // own: pulled narrower than its row by hand, the room beside it stays free (web/src/dashLayout.js)
          return { id: w.id, x: int(w.x, 0, 24 - wd, 0), y: int(w.y, 0, 2000, 0), w: wd, h: int(w.h, 1, 40, 6), ...(w.own === true && { own: true }) };
        });
      return { id: b.id, label: (typeof b.label === 'string' ? b.label.trim().slice(0, 40) : '') || 'Dashboard', items };
    });
}

systemRouter.put('/dashboard/layout', (req, res) => {
  if (Array.isArray(req.body?.boards)) {
    const boards = cleanBoards(req.body.boards);
    if (!boards.length) boards.push({ id: 'main', label: 'Übersicht', items: [] });
    setSetting('dashboard', { version: 5, boards });
    return res.json({ version: 5, boards });
  }
  const ids = new Set();
  let sections = (Array.isArray(req.body?.sections) ? req.body.sections.slice(0, 30) : [])
    .filter((x) => x && typeof x.id === 'string' && /^[a-z0-9-]{1,40}$/.test(x.id) && !ids.has(x.id) && ids.add(x.id))
    .map((x) => ({ id: x.id, label: (typeof x.label === 'string' ? x.label.trim().slice(0, 40) : '') || 'Gruppe' }));
  if (!sections.length) sections = DEFAULT_SECTIONS;
  const valid = new Set(sections.map((x) => x.id));
  const list = Array.isArray(req.body?.widgets) ? req.body.widgets.slice(0, 50) : [];
  const seen = new Set();
  const widgets = list
    .filter((w) => w && typeof w.id === 'string' && /^[a-z0-9-]{1,40}$/.test(w.id) && !seen.has(w.id) && seen.add(w.id))
    .map((w) => ({ id: w.id, size: 's', section: valid.has(w.section) ? w.section : sections[0].id }));
  setSetting('dashboard', { version: 4, sections, widgets });
  res.json({ version: 4, sections, widgets });
});

// ---------- Appearance (design + own adjustments, shared by all devices; light/dark stays per device) ----------

const APPEARANCE_ENUMS = {
  tint: ['design', 'neutral', 'warm', 'cool', 'primary'], pill: ['design', 'square', 'pill'], cards: ['border', 'flat', 'lines'],
  font: ['design', 'barlow', 'system', 'mono'], display: ['design', 'condensed', 'same'], size: ['small', 'normal', 'large', 'xlarge'],
  density: ['compact', 'normal', 'airy'], sidebar: ['design', 'light', 'dark', 'primary', 'bg'], motion: ['on', 'reduced', 'off'],
};
const HEX_KEYS = ['primary', 'primaryDark', 'secondary', 'secondaryDark'];

systemRouter.get('/appearance', (req, res) => res.json(getSetting('appearance', {})));

systemRouter.put('/appearance', (req, res) => {
  const b = req.body || {};
  const design = typeof b.design === 'string' && /^[a-z]{1,20}$/.test(b.design) ? b.design : 'standard';
  const custom = {};
  const c = b.custom && typeof b.custom === 'object' ? b.custom : {};
  for (const k of HEX_KEYS) if (typeof c[k] === 'string' && /^#[0-9a-f]{6}$/i.test(c[k])) custom[k] = c[k].toLowerCase();
  for (const [k, list] of Object.entries(APPEARANCE_ENUMS)) if (list.includes(c[k])) custom[k] = c[k];
  if (typeof c.round === 'number' && c.round >= 0 && c.round <= 2) custom.round = Math.round(c.round * 100) / 100;
  const value = { design, custom, updated: Date.now() };
  setSetting('appearance', value);
  res.json(value);
});

// ---------- Settings ----------

const PROXMOX_DEFAULTS = { url: '', tokenId: '', secret: '', node: '', verifyTls: false };

// what somebody without admin rights gets to see: the own part, and whether the admin has set up the rest
function ownSettings() {
  const smtp = getSetting('smtp', SMTP_DEFAULTS);
  const ntfy = getSetting('ntfy', NTFY_DEFAULTS);
  const air = getSetting('airtrail', airtrail.AIRTRAIL_DEFAULTS);
  const jf = { ...jellyfin.JELLYFIN_DEFAULTS, ...getSetting('jellyfin', jellyfin.JELLYFIN_DEFAULTS) };
  const steam = getSetting('steam', games.STEAM_DEFAULTS);
  return {
    own: true,
    smtp: { to: smtp.to, ready: Boolean(smtp.host) },
    ntfy: { ...ntfy, token: '', hasToken: Boolean(ntfy.token) },
    alerts: getSetting('alerts', ALERT_DEFAULTS),
    airtrail: { url: air.url, publicUrl: air.publicUrl, apiKey: '', hasKey: Boolean(air.apiKey) },
    jellyfin: {
      ready: Boolean(jf.url && jf.apiKey), connected: Boolean(jf.userId), userName: jf.userName || '',
      importWatched: jf.importWatched, autoAdd: jf.autoAdd, pushWatched: jf.pushWatched,
    },
    steam: { steamId: steam.steamId, autoAdd: steam.autoAdd !== false, apiKey: '', hasKey: Boolean(steam.apiKey) },
    spotify: spotify.publicConfig(),
  };
}

function masked() {
  if (!isAdmin()) return ownSettings();
  const proxmox = getSetting('proxmox', PROXMOX_DEFAULTS);
  const smtp = getSetting('smtp', SMTP_DEFAULTS);
  return {
    proxmox: { ...proxmox, secret: '', hasSecret: Boolean(proxmox.secret) },
    smtp: { ...smtp, pass: '', hasPass: Boolean(smtp.pass) },
    ntfy: (() => {
      const c = getSetting('ntfy', NTFY_DEFAULTS);
      return { ...c, token: '', hasToken: Boolean(c.token) };
    })(),
    alerts: getSetting('alerts', ALERT_DEFAULTS),
    updates: updateInfo(),
    homeassistant: (() => {
      const c = getSetting('homeassistant', HA_DEFAULTS);
      return { url: c.url, verifyTls: c.verifyTls, token: '', hasToken: Boolean(c.token) };
    })(),
    // one entry per controller; id is that of its network plan
    unifi: unifiConfigs().map((c) => ({
      id: c.plan, name: c.name, url: c.url, site: c.site, verifyTls: c.verifyTls, neighbors: c.neighbors, apiKey: '', hasKey: Boolean(c.apiKey), status: unifiStatus(c),
    })),
    netPlans: planList(),
    immich: (() => {
      const c = getSetting('immich', immich.IMMICH_DEFAULTS);
      return { ...c, apiKey: '', hasKey: Boolean(c.apiKey) };
    })(),
    airtrail: (() => {
      const c = getSetting('airtrail', airtrail.AIRTRAIL_DEFAULTS);
      return { ...c, apiKey: '', hasKey: Boolean(c.apiKey) };
    })(),
    tmdb: (() => {
      const c = getSetting('tmdb', media.TMDB_DEFAULTS);
      return { language: c.language, services: c.services || [], token: '', hasToken: Boolean(c.token) };
    })(),
    jellyfin: (() => {
      const c = { ...jellyfin.JELLYFIN_DEFAULTS, ...getSetting('jellyfin', jellyfin.JELLYFIN_DEFAULTS) };
      return { ...c, apiKey: '', hasKey: Boolean(c.apiKey) };
    })(),
    igdb: (() => {
      const c = getSetting('igdb', games.IGDB_DEFAULTS);
      return { clientId: c.clientId, clientSecret: '', hasSecret: Boolean(c.clientSecret) };
    })(),
    steam: (() => {
      const c = getSetting('steam', games.STEAM_DEFAULTS);
      return { steamId: c.steamId, autoAdd: c.autoAdd !== false, apiKey: '', hasKey: Boolean(c.apiKey) };
    })(),
    spotify: spotify.publicConfig(),
  };
}

function mergeIgdb(body) {
  const old = getSetting('igdb', games.IGDB_DEFAULTS);
  const clientId = String(body.clientId ?? old.clientId ?? '').trim();
  if (clientId && !/^[a-z0-9]{10,64}$/i.test(clientId)) throw new HttpError(400, 'Die Client-ID besteht nur aus Buchstaben und Ziffern');
  return { clientId, clientSecret: body.clientSecret ? String(body.clientSecret).trim() : old.clientSecret };
}

// the Steam ID may come as SteamID64, profile link or custom name; stored is the SteamID64
async function mergeSteam(body) {
  const old = getSetting('steam', games.STEAM_DEFAULTS);
  const apiKey = body.apiKey ? String(body.apiKey).trim() : old.apiKey;
  if (apiKey && !/^[A-F0-9]{32}$/i.test(apiKey)) throw new HttpError(400, 'Der Steam-Web-API-Schlüssel hat 32 Zeichen (Ziffern und A–F)');
  const raw = String(body.steamId ?? old.steamId ?? '').trim();
  const steamId = raw ? await games.normalizeSteamId(raw, { apiKey }) : '';
  return { apiKey, steamId, autoAdd: 'autoAdd' in body ? Boolean(body.autoAdd) : old.autoAdd !== false };
}

const TMDB_LANGUAGES = ['de-DE', 'de-AT', 'de-CH', 'en-US', 'en-GB'];
function mergeTmdb(body) {
  const old = getSetting('tmdb', media.TMDB_DEFAULTS);
  return {
    token: body.token ? String(body.token).trim() : old.token,
    language: TMDB_LANGUAGES.includes(body.language) ? body.language : old.language,
    services: Array.isArray(body.services) ? [...new Set(body.services.map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 50) : old.services || [],
  };
}

function mergeJellyfin(body) {
  const old = { ...jellyfin.JELLYFIN_DEFAULTS, ...getSetting('jellyfin', jellyfin.JELLYFIN_DEFAULTS) };
  const url = String(body.url ?? old.url ?? '').trim();
  const publicUrl = String(body.publicUrl ?? old.publicUrl ?? '').trim();
  for (const u of [url, publicUrl]) if (u && !/^https?:\/\/[^\s]+$/i.test(u)) throw new HttpError(400, 'Adresse muss mit http:// oder https:// beginnen');
  const userId = String(body.userId ?? old.userId ?? '').trim();
  if (userId && !/^[a-f0-9-]{32,36}$/i.test(userId)) throw new HttpError(400, 'Ungültige Benutzer-ID');
  const flag = (k) => (k in body ? Boolean(body[k]) : old[k]);
  // without admin rights the server and the Jellyfin user stay as they are; the user is changed by signing in
  if (!isAdmin()) return { ...old, importWatched: flag('importWatched'), autoAdd: flag('autoAdd'), pushWatched: flag('pushWatched') };
  return {
    url, publicUrl, userId, userName: userId === old.userId ? old.userName : '',
    apiKey: body.apiKey ? String(body.apiKey).trim() : old.apiKey,
    verifyTls: flag('verifyTls'), importWatched: flag('importWatched'), autoAdd: flag('autoAdd'), pushWatched: flag('pushWatched'),
  };
}

function mergeImmich(body) {
  const old = getSetting('immich', immich.IMMICH_DEFAULTS);
  return {
    url: String(body.url || '').trim(),
    publicUrl: String(body.publicUrl || '').trim(),
    apiKey: body.apiKey ? String(body.apiKey).trim() : old.apiKey,
    verifyTls: Boolean(body.verifyTls),
    slideSeconds: Math.max(3, Math.min(600, Math.round(Number(body.slideSeconds)) || old.slideSeconds)),
  };
}

function mergeAirtrail(body) {
  const old = getSetting('airtrail', airtrail.AIRTRAIL_DEFAULTS);
  // the server is the same for everybody, the key is the own one
  if (!isAdmin()) body = { ...old, apiKey: body.apiKey };
  const url = String(body.url || '').trim();
  const publicUrl = String(body.publicUrl || '').trim();
  for (const u of [url, publicUrl]) if (u && !/^https?:\/\/[^\s]+$/i.test(u)) throw new HttpError(400, 'Adresse muss mit http:// oder https:// beginnen');
  return {
    url,
    publicUrl,
    apiKey: body.apiKey ? String(body.apiKey).trim() : old.apiKey,
    verifyTls: Boolean(body.verifyTls),
  };
}

// Secret fields left empty in the form keep their stored value.
function mergeProxmox(body) {
  const old = getSetting('proxmox', PROXMOX_DEFAULTS);
  return {
    url: String(body.url || '').trim(),
    tokenId: String(body.tokenId || '').trim(),
    secret: body.secret ? String(body.secret).trim() : old.secret,
    node: String(body.node || '').trim(),
    verifyTls: Boolean(body.verifyTls),
  };
}

function mergeSmtp(body) {
  const old = getSetting('smtp', SMTP_DEFAULTS);
  if (!isAdmin()) {
    const to = String(body.to || '').trim();
    if (to && !/^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>".]+$/.test(to)) throw new HttpError(400, 'Das ist keine gültige E-Mail-Adresse');
    return { ...old, to };
  }
  return {
    host: String(body.host || '').trim(),
    port: Number(body.port) || 587,
    secure: Boolean(body.secure),
    user: String(body.user || '').trim(),
    pass: body.pass ? String(body.pass) : old.pass,
    from: String(body.from || '').trim(),
    to: String(body.to || '').trim(),
  };
}

systemRouter.get('/settings', (req, res) => res.json(masked()));

systemRouter.put('/settings/proxmox', (req, res) => {
  setSetting('proxmox', mergeProxmox(req.body || {}));
  res.json(masked());
});

systemRouter.post('/settings/proxmox/test', ah(async (req, res) => {
  res.json(await testConnection(mergeProxmox(req.body || {})));
}));

systemRouter.put('/settings/smtp', (req, res) => {
  setSetting('smtp', mergeSmtp(req.body || {}));
  res.json(masked());
});

systemRouter.post('/settings/smtp/test', ah(async (req, res) => {
  const smtp = mergeSmtp(req.body || {});
  if (!isAdmin() && smtp.to !== getSetting('smtp', SMTP_DEFAULTS).to) throw new HttpError(400, 'Speichere die Adresse zuerst, dann kannst du sie testen');
  await testMessage(() => sendMail('[Nexus] Test-E-Mail', 'Die E-Mail-Benachrichtigungen von Nexus funktionieren.', smtp));
  res.json({ ok: true });
}));

function mergeNtfy(body) {
  const old = getSetting('ntfy', NTFY_DEFAULTS);
  const server = trimSlashes(String(body.server || '').trim()) || NTFY_DEFAULTS.server;
  if (!/^https?:\/\//i.test(server)) throw new HttpError(400, 'Server muss mit http:// oder https:// beginnen');
  const topic = String(body.topic || '').trim();
  if (topic && !/^[\w-]{1,64}$/.test(topic)) throw new HttpError(400, 'Thema: nur Buchstaben, Ziffern, - und _ (max. 64 Zeichen)');
  return { server, topic, token: body.token ? String(body.token).trim() : old.token };
}

systemRouter.put('/settings/ntfy', (req, res) => {
  setSetting('ntfy', mergeNtfy(req.body || {}));
  res.json(masked());
});

systemRouter.post('/settings/ntfy/test', ah(async (req, res) => {
  await sendNtfy('ok', 'Nexus Test', 'Die Push-Benachrichtigungen von Nexus funktionieren.', mergeNtfy(req.body || {}));
  res.json({ ok: true });
}));

systemRouter.put('/settings/immich', (req, res) => {
  setSetting('immich', mergeImmich(req.body || {}));
  res.json(masked());
});

systemRouter.post('/settings/immich/test', ah(async (req, res) => {
  res.json(await immich.testConnection(mergeImmich(req.body || {})));
}));

systemRouter.put('/settings/airtrail', (req, res) => {
  setSetting('airtrail', mergeAirtrail(req.body || {}));
  res.json(masked());
});

systemRouter.post('/settings/airtrail/test', ah(async (req, res) => {
  res.json(await airtrail.testConnection(mergeAirtrail(req.body || {})));
}));

systemRouter.put('/settings/spotify', (req, res) => {
  spotify.saveConfig(req.body || {});
  res.json(masked());
});

systemRouter.put('/settings/tmdb', (req, res) => {
  setSetting('tmdb', mergeTmdb(req.body || {}));
  res.json(masked());
});

systemRouter.post('/settings/tmdb/test', ah(async (req, res) => {
  const c = mergeTmdb(req.body || {});
  if (!c.token) throw new HttpError(400, 'Bitte zuerst den Token eintragen');
  res.json(await media.testConnection(c));
}));

systemRouter.put('/settings/jellyfin', (req, res) => {
  const c = mergeJellyfin(req.body || {});
  setSetting('jellyfin', c);
  if (jellyfin.isConfigured(c)) jellyfin.sync();
  res.json(masked());
});

// who somebody is in Jellyfin is proven with the password there
systemRouter.post('/settings/jellyfin/login', ah(async (req, res) => {
  const who = await jellyfin.login(req.body?.username, req.body?.password);
  setSetting('jellyfin', { ...jellyfin.JELLYFIN_DEFAULTS, ...getSetting('jellyfin', jellyfin.JELLYFIN_DEFAULTS), userId: who.id, userName: who.name });
  jellyfin.sync();
  res.json(masked());
}));

systemRouter.delete('/settings/jellyfin/login', (req, res) => {
  setSetting('jellyfin', { ...jellyfin.JELLYFIN_DEFAULTS, ...getSetting('jellyfin', jellyfin.JELLYFIN_DEFAULTS), userId: '', userName: '' });
  res.json(masked());
});

systemRouter.post('/settings/jellyfin/test', adminOnly, ah(async (req, res) => {
  const c = mergeJellyfin(req.body || {});
  if (!c.url || !c.apiKey) throw new HttpError(400, 'Bitte Adresse und API-Schlüssel eintragen');
  res.json(await jellyfin.testConnection(c));
}));

systemRouter.put('/settings/igdb', (req, res) => {
  setSetting('igdb', mergeIgdb(req.body || {}));
  res.json(masked());
});

systemRouter.post('/settings/igdb/test', ah(async (req, res) => {
  const c = mergeIgdb(req.body || {});
  if (!c.clientId || !c.clientSecret) throw new HttpError(400, 'Bitte Client-ID und Client-Secret eintragen');
  res.json(await games.testIgdb(c));
}));

systemRouter.put('/settings/steam', ah(async (req, res) => {
  const c = await mergeSteam(req.body || {});
  setSetting('steam', c);
  // fill the library right away
  if (c.apiKey && c.steamId) games.syncSteam().catch(() => {});
  res.json(masked());
}));

systemRouter.post('/settings/steam/test', ah(async (req, res) => {
  const c = await mergeSteam(req.body || {});
  if (!c.apiKey || !c.steamId) throw new HttpError(400, 'Bitte API-Schlüssel und Steam-ID eintragen');
  res.json({ ...(await games.testSteam(c)), steamId: c.steamId });
}));

systemRouter.get('/settings/imdb', (req, res) => res.json(media.imdbStatus()));
systemRouter.post('/settings/imdb/refresh', (req, res) => {
  media.refreshImdb(true);
  res.json(media.imdbStatus());
});

function mergeHa(body) {
  const old = getSetting('homeassistant', HA_DEFAULTS);
  return {
    ...old,
    url: String(body.url || '').trim(),
    token: body.token ? String(body.token).trim() : old.token,
    verifyTls: Boolean(body.verifyTls),
  };
}

systemRouter.put('/settings/homeassistant', (req, res) => {
  setSetting('homeassistant', mergeHa(req.body || {}));
  haRestart();
  res.json(masked());
});

systemRouter.post('/settings/homeassistant/test', ah(async (req, res) => {
  const c = mergeHa(req.body || {});
  const [, config] = await Promise.all([ha('/', c), ha('/config', c)]);
  res.json({ version: config.version, name: config.location_name });
}));

function mergeUnifi(body, id = null) {
  const old = { ...UNIFI_DEFAULTS, ...(id ? planById(id)?.unifi : null) };
  const url = trimSlashes(String(body.url ?? old.url).trim());
  if (url && !/^https?:\/\/[^\s/]+/i.test(url)) throw new HttpError(400, 'Die Adresse beginnt mit https:// oder http://');
  return {
    url,
    apiKey: body.apiKey ? String(body.apiKey).trim() : old.apiKey,
    site: String(body.site ?? old.site).trim() || 'default',
    verifyTls: Boolean(body.verifyTls ?? old.verifyTls),
    neighbors: Boolean(body.neighbors ?? old.neighbors),
  };
}

// Several controllers, each with a network plan of the same name. A new one gets a plan of its own, or one made
// by hand that has no controller yet (body.plan).
const unifiPlanOf = (id) => {
  const p = planById(id);
  if (!p?.unifi) throw new HttpError(404, 'Diese UniFi-Anbindung gibt es nicht');
  return p;
};
const afterUnifi = (res) => {
  res.json(masked());
  // fill "Neu im Netz" right away instead of at the next round
  syncUnifiNeighbors().catch((e) => console.error('UniFi:', e.message));
};

systemRouter.post('/settings/unifi', adminOnly, (req, res) => {
  const body = req.body || {};
  const config = mergeUnifi(body);
  if (!config.url || !config.apiKey) throw new HttpError(400, 'Adresse und API-Schlüssel eintragen');
  if (body.plan) {
    const p = planById(body.plan);
    if (!p) throw new HttpError(400, 'Diesen Netzplan gibt es nicht mehr');
    if (p.unifi) throw new HttpError(400, `„${p.name}“ hat schon eine UniFi-Anbindung`);
    if (body.name !== undefined) updatePlan(p.id, { name: body.name });
    setPlanUnifi(p.id, config);
  } else {
    createPlan({ name: body.name }, config);
  }
  afterUnifi(res);
});

systemRouter.put('/settings/unifi/:id', adminOnly, (req, res) => {
  const p = unifiPlanOf(req.params.id);
  const body = req.body || {};
  const config = mergeUnifi(body, p.id);
  if (body.name !== undefined) updatePlan(p.id, { name: body.name });
  setPlanUnifi(p.id, config);
  forgetController(p.id);
  afterUnifi(res);
});

// the plan stays, as one made by hand: what was drawn and moved there is not lost
systemRouter.delete('/settings/unifi/:id', adminOnly, (req, res) => {
  const p = unifiPlanOf(req.params.id);
  setPlanUnifi(p.id, null);
  forgetController(p.id);
  res.json(masked());
});

systemRouter.post('/settings/unifi/test', adminOnly, ah(async (req, res) => {
  const id = req.body?.id ? unifiPlanOf(req.body.id).id : null;
  res.json(await unifiTest(mergeUnifi(req.body || {}, id)));
}));

// threshold where 0 switches the warning off
const limit = (v, fallback, max) => Math.min(Math.max(Math.round(Number(v ?? fallback)) || 0, 0), max);

systemRouter.put('/settings/alerts', (req, res) => {
  const b = req.body || {};
  setSetting('alerts', {
    email: Boolean(b.email),
    ntfy: Boolean(b.ntfy),
    serviceDown: Boolean(b.serviceDown),
    guestDown: Boolean(b.guestDown),
    proxmoxDown: Boolean(b.proxmoxDown),
    deviceDown: Boolean(b.deviceDown),
    deviceLimits: Boolean(b.deviceLimits ?? true),
    netCpu: limit(b.netCpu, 90, 100),
    netMem: limit(b.netMem, 90, 100),
    netTemp: limit(b.netTemp, 80, 120),
    deviceEvents: Boolean(b.deviceEvents ?? true),
    newDevices: Boolean(b.newDevices),
    printerAlerts: Boolean(b.printerAlerts ?? true),
    netToner: limit(b.netToner, 10, 100),
    backupAlerts: Boolean(b.backupAlerts ?? true),
    backupDays: limit(b.backupDays, 8, 365),
    diskHealth: Boolean(b.diskHealth ?? true),
    diskWear: limit(b.diskWear, 10, 100),
    diskThreshold: Math.min(Math.max(Number(b.diskThreshold) || 90, 50), 99),
    warrantyDays: Math.min(Math.max(Number(b.warrantyDays) || 30, 1), 365),
    certDays: Math.min(Math.max(Number(b.certDays ?? 14) || 0, 0), 90),
    loginAlerts: Boolean(b.loginAlerts),
    ipChange: Boolean(b.ipChange),
    wanDown: Boolean(b.wanDown ?? true),
    newEpisodes: Boolean(b.newEpisodes),
    gameReleases: Boolean(b.gameReleases ?? true),
    financeReminder: Boolean(b.financeReminder),
    financeReminderDay: Math.min(Math.max(Math.round(Number(b.financeReminderDay ?? 6)), 0), 6),
    financeReminderHour: Math.min(Math.max(Math.round(Number(b.financeReminderHour ?? 10)), 0), 23),
    travelReminders: Boolean(b.travelReminders),
    travelReminderHour: Math.min(Math.max(Math.round(Number(b.travelReminderHour ?? 18)), 0), 23),
  });
  res.json(masked());
});

// ---------- Backup & system info ----------

// all databases as one archive: homelab.db and, for every account, users/<id>/personal.db; the folders are the same
// as below data/, so unpacking it there restores everything
systemRouter.get('/backup', adminOnly, ah(async (req, res) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-backup-'));
  const clean = () => fs.rm(dir, { recursive: true, force: true }, () => {});
  try {
    const names = [];
    for (const { name, backup } of databaseFiles()) {
      fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
      await backup(path.join(dir, name));
      names.push(name);
    }
    await new Promise((resolve, reject) => {
      const tar = spawn('tar', ['-czf', 'backup.tar.gz', ...names], { cwd: dir, stdio: 'ignore' });
      tar.on('error', reject);
      tar.on('close', (code) => (code ? reject(new Error(`tar beendet mit ${code}`)) : resolve()));
    });
  } catch (e) {
    clean();
    throw e;
  }
  res.download(path.join(dir, 'backup.tar.gz'), `nexus-backup-${isoDay()}.tar.gz`, clean);
}));

systemRouter.get('/system', (req, res) => {
  let disk = null;
  try {
    const st = fs.statfsSync(DATA_DIR);
    disk = { total: st.blocks * st.bsize, free: st.bavail * st.bsize };
  } catch {}
  res.json({ disk, version: VERSION });
});
