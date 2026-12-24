// Trips and shopping lists that somebody else shares (server/src/shares.js): the same requests with the owner in front.
const via = (entry, area) => (entry?.owner ? `/api/of/${entry.owner.id}/${area}` : `/api/${area}`);
export const tripApi = (trip) => via(trip, 'travel');
export const listApi = (list) => via(list, 'food');

/** ids of different owners may be the same */
export const entryKey = (entry) => (entry.owner ? `${entry.owner.id}-${entry.id}` : String(entry.id));

export function tripPage(trip, tab, more = {}) {
  const query = new URLSearchParams({ ...(trip.owner && { of: trip.owner.id }), ...more }).toString();
  return `/travel/${trip.id}${tab ? `/${tab}` : ''}${query ? `?${query}` : ''}`;
}
/** Guests can't open the files of the owner by their path, only through the entry they hang on. */
export function tripFile(trip, kind, entry, download = false) {
  if (trip.owner) return `${tripApi(trip)}/${kind === 'booking' ? `bookings/${entry.booking_id || entry.id}/file` : `item-files/${entry.id}`}`;
  return `/api/files/${download ? 'download' : 'raw'}?path=${encodeURIComponent(entry.file)}`;
}
export const mayEditEntry = (entry) => !entry.owner || entry.edit !== false;
