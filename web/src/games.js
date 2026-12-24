export const GAME_STATUS = {
  playing: { label: 'Spiele ich', tone: 'accent' },
  planned: { label: 'Geplant', tone: '' },
  paused: { label: 'Pausiert', tone: 'warn' },
  done: { label: 'Durchgespielt', tone: 'ok' },
  dropped: { label: 'Abgebrochen', tone: 'err' },
};

const num = (v, d = 0) => Number(v).toLocaleString('de-DE', { maximumFractionDigits: d });

export function hours(min) {
  if (!min) return '0 Std.';
  if (min < 60) return `${Math.round(min)} Min.`;
  const h = min / 60;
  return `${num(h < 10 ? Math.round(h * 2) / 2 : Math.round(h), 1)} Std.`;
}

export const hoursNum = (h) => `${num(h, 1)} Std.`;

export function ago(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const days = Math.round((today - new Date(d.getFullYear(), d.getMonth(), d.getDate())) / 86400000);
  if (days <= 0) return 'heute';
  if (days === 1) return 'gestern';
  if (days < 7) return `vor ${days} Tagen`;
  return d.toLocaleDateString('de-DE', { day: 'numeric', month: 'short', year: d.getFullYear() === today.getFullYear() ? undefined : 'numeric' });
}

export const scoreTone = (v) => (v == null ? '' : v >= 75 ? 'good' : v >= 50 ? 'mid' : 'bad');
