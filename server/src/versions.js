import { HttpError } from './util.js';

// `base` says which version the changes belong to; if that is not the stored one any more, the page gets a 409 and asks
// which one shall stay. `tab` recognises the own last save if only its answer got lost.
const last = new Map();

/** without `base` it always goes through */
export function checkBase(key, version, body) {
  const { base, tab } = body || {};
  if (base === undefined || base === version) return;
  const own = last.get(key);
  if (tab && own?.tab === tab && own.version === version) return;
  throw Object.assign(new HttpError(409, 'Inzwischen woanders geändert'), { code: 'conflict' });
}

export const savedBy = (key, version, body) => { last.set(key, { tab: body?.tab, version }); };
