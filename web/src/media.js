export const img = (p, size = 'w342') => (p ? `/api/media/img/${size}${p}` : null);
export const epLabel = (s, e) => `S${String(s).padStart(2, '0')}E${String(e).padStart(2, '0')}`;
