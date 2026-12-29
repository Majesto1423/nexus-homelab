import crypto from 'node:crypto';
import express from 'express';
import { adminOnly } from './access.js';
import { KINDS, prefixOf } from './alertchoice.js';
import { record } from './audit.js';
import { brandName } from './brand.js';
import { db, runAsSystem } from './db.js';
import { ah, HttpError, logLine, NUMBER, ownKey, text, where } from './util.js';
import { publicFetch } from './webfetch.js';

// What a whole team hears: chosen by an admin and independent of what the accounts chose. Personal messages (tell.js,
// reminders) never get here.

const MAX_CHANNELS = 50;
const list = (json) => { try { const v = JSON.parse(json); return Array.isArray(v) ? v : []; } catch { return []; } };
const read = (row) => row && {
  ...row, kinds: list(row.kinds), paused: Boolean(row.paused),
  groups: db.prepare('SELECT group_id AS id FROM notify_channel_groups WHERE channel_id = ? ORDER BY group_id').all(row.id).map((g) => g.id),
};
const all = () => db.prepare('SELECT * FROM notify_channels ORDER BY name COLLATE NOCASE, id').all().map(read);
const find = (id) => read(db.prepare('SELECT * FROM notify_channels WHERE id = ?').get(Number(id) || 0));

const hostOf = (address) => { try { return new URL(address).host; } catch { return ''; } };
/** whoever has the address can write into the channel, so it never leaves the server again */
export const channelList = () => all().map((c) => ({
  id: c.id, name: c.name, type: c.type, host: hostOf(c.address), hasToken: Boolean(c.token), kinds: c.kinds, devices: c.devices, groups: c.groups, paused: c.paused,
  lastOk: c.last_ok, error: c.last_error, failedAt: c.failed_at,
}));

const time = (ts) => `${new Date(ts).toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' })} Uhr`;
const headline = (e) => `${prefixOf(e.level)} · ${e.source}`;
function footer(e) {
  const groups = [...new Set(e.devices.flatMap((d) => d.groups))];
  return cut([brandName(), time(e.ts), groups.length && `${groups.length > 1 ? 'Gruppen' : 'Gruppe'} ${groups.join(', ')}`].filter(Boolean).join(' · '));
}
// Teams takes 28 KB for a message, Slack 3000 characters for a section, and "&" becomes five there
const LONGEST = 500;
const AT_ONCE = 10;
const cut = (s) => (s.length > LONGEST ? `${s.slice(0, LONGEST - 1).toWellFormed()}…` : s);

const COLOR = { ok: 'good', warning: 'warning', error: 'attention' };
const DOT = { ok: '🟢', warning: '🟠', error: '🔴' };
const escapeSlack = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// Names of unknown devices come from the devices themselves. A TextBlock would read them as Markdown, links included,
// a RichTextBlock does not.
const line = (words, look, more) => ({ type: 'RichTextBlock', ...more, inlines: [{ type: 'TextRun', text: words, ...look }] });
const slackText = (words) => ({ type: 'mrkdwn', verbatim: true, text: words });

const BODY = {
  teams: (events) => ({
    type: 'message',
    attachments: [{
      contentType: 'application/vnd.microsoft.card.adaptive',
      contentUrl: null,
      content: {
        $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
        type: 'AdaptiveCard',
        version: '1.2',
        msteams: { width: 'Full' },
        body: events.flatMap((e, i) => [
          line(headline(e), { weight: 'bolder', color: COLOR[e.level] || 'default' }, i ? { separator: true, spacing: 'medium' } : {}),
          line(cut(e.message), {}, { spacing: 'small' }),
          line(footer(e), { size: 'small', isSubtle: true }, { spacing: 'small' }),
        ]),
      },
    }],
  }),
  // `text` is what the notification on the phone shows
  slack: (events) => ({
    text: events.map((e) => escapeSlack(`${headline(e)}: ${cut(e.message)}`)).join('\n'),
    blocks: events.flatMap((e) => [
      { type: 'section', text: slackText(`${DOT[e.level] ? `${DOT[e.level]} ` : ''}*${escapeSlack(headline(e))}*\n${escapeSlack(cut(e.message))}`) },
      { type: 'context', elements: [slackText(escapeSlack(footer(e)))] },
    ]),
  }),
  // documented in the README
  json: ([e]) => ({
    id: e.id, app: brandName(), event: e.kind, level: e.level, source: e.source, title: headline(e), message: e.message, time: new Date(e.ts).toISOString(), devices: e.devices,
  }),
};

const SLACK_GONE = 'Slack kennt diesen Webhook nicht mehr. Leg ihn dort neu an und trag die neue Adresse ein.';
const SLACK = {
  no_service: SLACK_GONE, no_service_id: SLACK_GONE, no_active_hooks: SLACK_GONE, invalid_token: SLACK_GONE, no_team: SLACK_GONE, team_disabled: SLACK_GONE,
  channel_is_archived: 'Der Kanal ist in Slack archiviert',
  channel_not_found: 'Den Kanal gibt es in Slack nicht mehr',
  action_prohibited: 'Slack erlaubt es nicht, in diesen Kanal zu schreiben',
  posting_to_general_channel_denied: 'Slack erlaubt es nicht, in diesen Kanal zu schreiben',
};
function refusal(channel, { status }, said) {
  const host = hostOf(channel.address);
  if (channel.type === 'slack' && ownKey(SLACK, said)) return SLACK[said];
  if (channel.type === 'teams' && /(^|\.)office\.com$/.test(host)) return `Diese Art von Webhook hat Microsoft im Mai 2026 abgeschaltet (${status}). Leg in Teams einen neuen über „Workflows“ an.`;
  if (channel.type === 'teams' && (status === 401 || status === 403)) return `Teams lehnt die Nachricht ab (${status}). Nimm in „Workflows“ die Vorlage, bei der jeder mit der Adresse senden darf, und kopiere die Adresse vollständig.`;
  if (status === 401 || status === 403) return `${host} lehnt die Nachricht ab (${status})`;
  if (status === 404 || status === 410) return `Unter dieser Adresse gibt es keinen Webhook (${status})`;
  if (status === 429) return `${host} nimmt gerade keine weiteren Nachrichten an`;
  if (status >= 300 && status < 400) return `${host} leitet auf eine andere Adresse weiter (${status}), trag diese ein`;
  return `${host} antwortet mit ${status}${said ? `: ${logLine(said).slice(0, 160)}` : ''}`;
}

async function answerOf(res) {
  const parts = [];
  let size = 0;
  try {
    for await (const part of res.body || []) {
      parts.push(part);
      size += part.length;
      if (size > 2000) break;
    }
  } catch {}
  return Buffer.concat(parts).toString('utf8').trim();
}

/** throws an HttpError; `again`: it may work later, `after`: how long the other side wants to be left alone */
async function post(channel, events) {
  let res;
  try {
    res = await publicFetch(channel.address, {
      lan: true,
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(channel.type === 'json' && channel.token ? { Authorization: `Bearer ${channel.token}` } : {}) },
      body: JSON.stringify(BODY[channel.type](events)),
      // longer than the 10 s undici takes to notice that there is no connection
      signal: AbortSignal.timeout(20000),
    });
  } catch (e) { throw Object.assign(e, { again: e.status === 502 }); }
  const said = await answerOf(res);
  // Teams may say so in the text of a successful answer
  const busy = res.status === 429 || (channel.type === 'teams' && /HTTP error 429/.test(said));
  if (res.ok && !busy) return;
  throw Object.assign(new HttpError(502, refusal(channel, busy ? { status: 429 } : res, said)), {
    again: busy || res.status === 408 || res.status >= 500, after: Math.min(Number(res.headers.get('retry-after')) || 0, 600) * 1000,
  });
}

function note(id, error = null) {
  try {
    if (error) db.prepare('UPDATE notify_channels SET last_error = ?, failed_at = ? WHERE id = ?').run(error, Date.now(), id);
    else db.prepare('UPDATE notify_channels SET last_ok = ?, last_error = NULL, failed_at = NULL WHERE id = ?').run(Date.now(), id);
  } catch (e) { console.error('Kanal:', e.message); }
}

// Slack takes one message a second and Teams about a hundred an hour, so what happens at the same time goes out
// together. A ticket system needs every event on its own. "Internet weg" can only go out once it is back: 50 minutes.
export const pace = { gap: 1000, again: [10, 60, 300, 900, 1800].map((s) => s * 1000) };
const MAX_WAITING = 200;
const queues = new Map();
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms).unref(); });

async function deliver(id, waiting) {
  let wait = pace.gap;
  let tries = 0;
  try {
    for (;;) {
      await sleep(wait);
      const channel = waiting.length ? find(id) : null;
      if (!channel || channel.paused) return;
      const batch = waiting.slice(0, channel.type === 'json' ? 1 : AT_ONCE);
      wait = pace.gap;
      try {
        await post(channel, batch);
        note(id);
      } catch (e) {
        note(id, e.message);
        console.error(logLine(`Kanal ${channel.name}: ${e.message}`));
        if (e.again && tries < pace.again.length) {
          wait = Math.max(pace.again[tries++], e.after || 0);
          continue;
        }
      }
      tries = 0;
      waiting.splice(0, batch.length);
    }
  } finally {
    // in the same step as the look at the empty list, so that nothing gets into a list nobody reads any more
    queues.delete(id);
  }
}

function enqueue(id, event) {
  const waiting = queues.get(id);
  if (waiting) {
    if (waiting.length < MAX_WAITING) waiting.push(event);
    return;
  }
  const first = [event];
  queues.set(id, first);
  runAsSystem(() => deliver(id, first)).catch((e) => console.error('Kanal:', e.message));
}

const groupsOf = (device) => db.prepare('SELECT g.id, g.name FROM notify_groups g JOIN notify_group_devices d ON d.group_id = g.id WHERE d.device_id = ? ORDER BY g.name COLLATE NOCASE').all(device);

export function hears(channel, kind, device = null) {
  if (channel.paused || !channel.kinds.includes(kind)) return false;
  return !KINDS[kind].device || channel.devices === 'all' || groupsOf(device).some((g) => channel.groups.includes(g.id));
}

export function sendToChannel(channel, kind, level, message, devices = []) {
  const about = db.prepare('SELECT id, hostname AS name, ip FROM net_devices WHERE id = ?');
  enqueue(channel.id, {
    id: crypto.randomUUID(), kind, level, source: KINDS[kind].source, message: logLine(message), ts: Date.now(),
    devices: devices.map((id) => about.get(id)).filter(Boolean)
      .map((d) => ({ ...d, groups: groupsOf(d.id).filter((g) => channel.devices === 'all' || channel.groups.includes(g.id)).map((g) => g.name) })),
  });
}

/** a broken channel must not stop what reported the message, a login for example */
export function eachChannel(fn) {
  try { for (const channel of all()) fn(channel); } catch (e) { console.error('Kanäle:', e.message); }
}
export const tellChannels = (kind, level, message, devices = []) => eachChannel((c) => {
  if (hears(c, kind, devices[0])) sendToChannel(c, kind, level, message, devices);
});

function clean(b, old) {
  const v = {
    type: b.type ?? old?.type, name: 'name' in b ? text(b.name, 60) : old?.name, address: b.address ? String(b.address).trim() : old?.address,
    token: b.token === null ? '' : b.token ? String(b.token).trim() : old?.token || '',
    kinds: 'kinds' in b ? Object.keys(KINDS).filter((k) => Array.isArray(b.kinds) && b.kinds.includes(k)) : old?.kinds || [],
    devices: 'devices' in b ? (b.devices === 'groups' ? 'groups' : 'all') : old?.devices || 'all',
    groups: 'groups' in b ? db.prepare('SELECT id FROM notify_groups WHERE id IN (SELECT value FROM json_each(?)) ORDER BY id').all(JSON.stringify(Array.isArray(b.groups) ? b.groups.map(Number) : [])).map((g) => g.id) : old?.groups || [],
    paused: 'paused' in b ? Boolean(b.paused) : old?.paused || false,
  };
  if (!ownKey(BODY, v.type)) throw new HttpError(400, 'Bitte auswählen, wohin die Meldungen gehen');
  if (!v.address) throw new HttpError(400, 'Die Adresse des Webhooks fehlt');
  const url = v.address.length <= 2000 && URL.canParse(v.address) ? new URL(v.address) : null;
  const secure = url?.protocol === 'https:';
  if (!secure && (v.type !== 'json' || url?.protocol !== 'http:')) throw new HttpError(400, `Die Adresse muss mit ${v.type === 'json' ? 'http:// oder https://' : 'https://'} beginnen`);
  if (url.username || url.password) throw new HttpError(400, 'Die Adresse darf keinen Benutzernamen und kein Passwort enthalten');
  if (/[^\x21-\x7e]/.test(v.token) || v.token.length > 500) throw new HttpError(400, 'Der Schlüssel darf nur Buchstaben, Ziffern und Zeichen ohne Leerzeichen enthalten');
  return v;
}

function save(id, v) {
  const row = { ...v, kinds: JSON.stringify(v.kinds), paused: v.paused ? 1 : 0 };
  return db.transaction(() => {
    if (id) db.prepare('UPDATE notify_channels SET name = @name, type = @type, address = @address, token = @token, kinds = @kinds, devices = @devices, paused = @paused WHERE id = @id').run({ ...row, id });
    else id = Number(db.prepare('INSERT INTO notify_channels (name, type, address, token, kinds, devices, paused) VALUES (@name, @type, @address, @token, @kinds, @devices, @paused)').run(row).lastInsertRowid);
    db.prepare('DELETE FROM notify_channel_groups WHERE channel_id = ?').run(id);
    const add = db.prepare('INSERT INTO notify_channel_groups (channel_id, group_id) VALUES (?, ?)');
    for (const g of v.groups) add.run(id, g);
    return id;
  })();
}

const TYPES = { teams: 'Microsoft Teams', slack: 'Slack', json: 'Anderes Programm' };
const sameWay = (a, b) => a.type === b.type && a.address === b.address && a.token === b.token;
/** for the log: of the address and the token only that they are different */
function changed(old, v) {
  const names = (kinds) => kinds.join(', ');
  return [
    old.name !== v.name && { f: 'Name', a: old.name, b: v.name }, old.type !== v.type && { f: 'Art', a: TYPES[old.type], b: TYPES[v.type] },
    old.address !== v.address && { f: 'Adresse' }, old.token !== v.token && { f: 'Schlüssel' }, names(old.kinds) !== names(v.kinds) && { f: 'Auswahl der Meldungen' },
    (old.devices !== v.devices || names(old.groups) !== names(v.groups)) && { f: 'Auswahl der Geräte' }, old.paused !== v.paused && { f: 'Angehalten', a: old.paused ? 'ja' : 'nein', b: v.paused ? 'ja' : 'nein' },
  ].filter(Boolean);
}
const named = (v) => { if (!v.name) throw new HttpError(400, 'Bitte einen Namen angeben'); return v; };
const need = (id) => { const c = find(id); if (!c) throw new HttpError(404, 'Diesen Kanal gibt es nicht mehr'); return c; };
const answer = (id) => ({ id, channels: channelList() });

export const channelsRouter = express.Router();
channelsRouter.use('/settings/channels', adminOnly);
channelsRouter.get('/settings/channels', (req, res) => res.json(channelList()));
channelsRouter.post('/settings/channels', (req, res) => {
  if (all().length >= MAX_CHANNELS) throw new HttpError(400, 'Zu viele Kanäle');
  const v = named(clean(req.body, null));
  const id = save(null, v);
  record('settings', 'Meldungskanal angelegt', v.name, [{ f: 'Art', a: '', b: TYPES[v.type] }]);
  res.json(answer(id));
});
/** also before it is saved */
channelsRouter.post('/settings/channels/test', ah(async (req, res) => {
  const old = req.body.id ? need(req.body.id) : null;
  const v = clean(req.body, old);
  await post(v, [{ id: crypto.randomUUID(), kind: 'test', level: 'test', source: 'Nexus', message: 'So sehen die Meldungen von Nexus hier aus.', ts: Date.now(), devices: [] }]);
  if (old && sameWay(old, v)) note(old.id);
  res.json({ ok: true, channels: channelList() });
}));
channelsRouter.put('/settings/channels/:id', where({ id: NUMBER }), (req, res) => {
  const old = need(req.params.id);
  const v = named(clean(req.body, old));
  save(old.id, v);
  if (!sameWay(old, v)) db.prepare('UPDATE notify_channels SET last_error = NULL, failed_at = NULL WHERE id = ?').run(old.id);
  const detail = changed(old, v);
  if (detail.length) record('settings', 'Meldungskanal geändert', v.name, detail);
  res.json(answer(old.id));
});
channelsRouter.delete('/settings/channels/:id', where({ id: NUMBER }), (req, res) => {
  const old = need(req.params.id);
  db.prepare('DELETE FROM notify_channels WHERE id = ?').run(old.id);
  record('settings', 'Meldungskanal gelöscht', old.name);
  res.json(answer(null));
});
