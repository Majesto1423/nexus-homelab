import { HttpError } from './util.js';

const NO_SPACE = [507, 'Auf dem Server ist kein Speicherplatz mehr frei'];
const FAILURES = {
  ENOENT: [404, 'Das gibt es nicht mehr'],
  EEXIST: [409, 'Das gibt es schon'],
  ENAMETOOLONG: [400, 'Der Name ist zu lang'],
  ENOSPC: NO_SPACE,
  SQLITE_FULL: NO_SPACE,
  LIMIT_FILE_SIZE: [413, 'Die Datei ist zu groß'],
  LIMIT_FILE_COUNT: [400, 'Zu viele Dateien auf einmal'],
  LIMIT_UNEXPECTED_FILE: [400, 'Zu viele Dateien auf einmal'],
  'entity.too.large': [413, 'Das ist zu viel auf einmal'],
  'entity.parse.failed': [400, 'Die Anfrage ist nicht lesbar'],
};

export function answerTo(err) {
  if (err instanceof HttpError) return [err.status, err.message, err.code];
  const spawning = String(err.syscall).startsWith('spawn'); // a missing program is not a missing file
  const known = FAILURES[err.type] || (!spawning && FAILURES[err.code]);
  if (known) return known;
  if (String(err.code).startsWith('SQLITE_CONSTRAINT') || /^SQLite3 can only bind/.test(err.message)) return [400, 'Eine Angabe fehlt oder hat das falsche Format'];
  const status = err.status || (err.name === 'MulterError' ? 400 : 500);
  return [status, status === 404 ? 'Nicht gefunden' : status < 500 ? 'Ungültige Anfrage' : 'Serverfehler'];
}

export function onError(err, req, res, next) {
  const [status, error, code] = answerTo(err);
  const expected = err instanceof HttpError || err.name === 'MulterError' || err.status < 500;
  if (status >= 500 || !expected) console.error(err);
  // a stream that fails after it started can't get a JSON answer any more
  if (res.headersSent) return next(err);
  res.status(status).json({ error, code });
}
