import { brandName } from './brand.js';
import { allUsers, currentUser, getSetting, runAs } from './db.js';
import { HttpError, trimSlashes } from './util.js';
import { publicFetch } from './webfetch.js';

export const NTFY_DEFAULTS = { server: 'https://ntfy.sh', topic: '', token: '' };

const PRIORITY = { error: 4, warning: 3, ok: 2 };
const TAGS = { error: ['rotating_light'], warning: ['warning'], ok: ['white_check_mark'] };

// Only admins may name any server, otherwise this would be a way to send requests to devices in the network.
const serverOf = (c) => trimSlashes(c.server || '').toLowerCase();
function trusted(c) {
  const me = currentUser();
  return !me || me.admin || allUsers().some((u) => u.admin && serverOf(runAs(u, () => getSetting('ntfy', NTFY_DEFAULTS))) === serverOf(c));
}

export async function sendNtfy(level, title, message, override, extra = {}) {
  const c = override || getSetting('ntfy', NTFY_DEFAULTS);
  if (!c.server || !c.topic) throw new HttpError(400, 'ntfy ist nicht eingerichtet (Server und Thema fehlen)');
  const res = await (trusted(c) ? fetch : publicFetch)(trimSlashes(c.server) + '/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(c.token ? { Authorization: `Bearer ${c.token}` } : {}) },
    body: JSON.stringify({
      topic: c.topic,
      title: title.replace(/^Nexus\b/, () => brandName()),
      message,
      priority: PRIORITY[level] || 3,
      tags: extra.tags || TAGS[level] || [],
      click: extra.click || 'homelab://open',
    }),
    signal: AbortSignal.timeout(10000),
  }).catch((e) => {
    if (e.privateAddress) throw new HttpError(400, 'Ein ntfy-Server im Heimnetz geht nur, wenn ihn auch ein Admin benutzt');
    const why = e.name === 'TimeoutError' ? 'Zeitüberschreitung' : e.cause?.code || e.cause?.errors?.[0]?.code || e.cause?.message || e.message;
    throw new HttpError(502, `ntfy-Server nicht erreichbar (${why})`);
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new HttpError(502, `ntfy antwortet mit ${res.status}${body ? `: ${body.slice(0, 200)}` : ''}`);
  }
}
