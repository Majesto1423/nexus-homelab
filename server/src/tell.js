import { ALERT_DEFAULTS, getSetting, personalAlert, runAs } from './db.js';
import { sendMail } from './mailer.js';
import { sendNtfy } from './ntfy.js';

/** a message for one account: in its list and, where that is switched on, by ntfy and e-mail */
export function tell(id, source, message, { title = message, text = message, level = 'ok', extra } = {}) {
  runAs(id, () => {
    personalAlert(source, message, level);
    const alerts = getSetting('alerts', ALERT_DEFAULTS);
    const failed = (how) => (e) => console.error(`${how} fehlgeschlagen:`, e.message);
    if (alerts.ntfy) sendNtfy(level, title, text, undefined, extra).catch(failed('ntfy'));
    if (alerts.email) sendMail(`[Nexus] ${title}`, `${text}\n\nNexus → ${source}`).catch(failed('E-Mail'));
  });
}
