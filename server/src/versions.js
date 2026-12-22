import { HttpError } from './util.js';

// Long texts save themselves while somebody types (web/src/autosave.js). When the same one is open on two devices, the
// later save would silently replace what the other device wrote. So a page says with `base` which version its changes
// belong to; if that is not the stored one any more, it gets a 409 and asks the person which version shall stay.
// `tab` recognises the own last save if only its answer got lost on the way. This is kept in memory: after a restart
// the page asks once more than necessary at worst.
const last = new Map(); // text → { tab, version }

/** version: of what is stored now, null if there is nothing yet; body: the request, without `base` it always goes through */
export function checkBase(key, version, body) {
  const { base, tab } = body || {};
  if (base === undefined || base === version) return;
  const own = last.get(key);
  if (tab && own?.tab === tab && own.version === version) return;
  throw Object.assign(new HttpError(409, 'Inzwischen woanders geändert'), { code: 'conflict' });
}

export const savedBy = (key, version, body) => { last.set(key, { tab: body?.tab, version }); };
