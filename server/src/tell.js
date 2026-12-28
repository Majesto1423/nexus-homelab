import { choice } from './alertchoice.js';
import { personalAlert, runAs } from './db.js';
import { sendMail } from './mailer.js';
import { sendNtfy } from './ntfy.js';

/** A message for one account: in its list and, where that is switched on, by ntfy and e-mail. False if it does not want this kind. */
export function tell(id, kind, source, message, { title = message, text = message, level = 'ok', extra } = {}) {
  return runAs(id, () => {
    const c = choice();
    if (!c[kind]) return false;
    personalAlert(source, message, level);
    const failed = (how) => (e) => console.error(`${how} fehlgeschlagen:`, e.message);
    if (c.ntfy) sendNtfy(level, title, text, undefined, extra).catch(failed('ntfy'));
    if (c.email) sendMail(`[Nexus] ${title}`, `${text}\n\nNexus → ${source}`).catch(failed('E-Mail'));
    return true;
  });
}
