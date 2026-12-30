import { Link } from 'react-router-dom';
import { api } from '../api.js';
import { isAdmin } from '../access.js';
import { counted } from '../format.js';
import { isDisabled, moduleOn } from '../modules.js';
import NotifyGroups from './NotifyGroups.jsx';
import { NumberRow, Pill, RowsHead, SetCard, SetRow, ToggleRow, hourOptions, weekdays } from './settingsUi.jsx';
import { toast } from './ui.jsx';

// [key, title, description, the module it takes]. What a key means is told in server/src/alertchoice.js.
export const HOMELAB = [
  ['serviceDown', 'Dienste', 'Nicht erreichbar / wieder erreichbar', 'services'],
  ['certs', 'Zertifikate', 'Das Zertifikat eines Dienstes läuft bald ab', 'services'],
  ['proxmoxDown', 'Proxmox', 'Ein Node ist nicht erreichbar / wieder erreichbar', 'proxmox'],
  ['guestDown', 'VMs und Container', 'Unerwartet gestoppt', 'proxmox'],
  ['storageFull', 'Speicher', 'Ein Speicher in Proxmox ist fast voll', 'proxmox'],
  ['backupAlerts', 'Backups', 'Proxmox-Backup fehlgeschlagen, zu alt oder keins bekannt', 'proxmox'],
  ['diskHealth', 'Festplatten', 'SMART-Fehler, verschlissene SSD, fehlende Platte oder gestörter ZFS-Pool in Proxmox', 'proxmox'],
  ['wanDown', 'Internet', 'Seit zwei Minuten weg / wieder da, mit Dauer', 'network'],
  // checked without the module too
  ['ipChange', 'Öffentliche IP', 'Die öffentliche IP-Adresse hat sich geändert', () => isAdmin() || moduleOn('network')],
  ['newDevices', 'Neue Geräte im Netz', 'Ein unbekanntes Gerät meldet sich beim Router. Handys wechseln ihre Adresse und können mehrfach auftauchen', 'network'],
  ['warranty', 'Garantien', 'Die Garantie eines Eintrags im Inventar läuft bald ab', 'inventory'],
  ['loans', 'Überfällige Rückgaben', 'Etwas Ausgegebenes aus dem Inventar ist nicht rechtzeitig zurück', 'inventory'],
];
export const DEVICES = [
  ['deviceDown', 'Ausfälle', 'Nicht erreichbar / wieder erreichbar'],
  ['deviceLimits', 'Auslastung und Temperatur', 'Fünf Minuten lang über einem Schwellenwert'],
  ['deviceEvents', 'Ports, Neustarts und SNMP', 'Ein überwachter Port fällt auf, ein Gerät startet neu oder SNMP antwortet nicht mehr'],
  ['printerAlerts', 'Drucker', 'Toner oder Tinte fast leer, Papierstau, kein Papier und andere Störungen'],
];
const MEDIA = [
  ['newEpisodes', 'Neue Folgen', 'Neue Folge einer Serie, die du schaust oder gesehen hast', 'media'],
  ['gameReleases', 'Spiele erscheinen', 'Ein Spiel aus deiner Liste erscheint heute', 'games'],
];
// [key, title, description, unit, min, max, the module it takes], the same for everybody
const THRESHOLDS = [
  ['diskThreshold', 'Speicher-Warnung', 'Ab dieser Belegung eines Speichers', '%', 50, 99, 'proxmox'],
  ['netCpu', 'Netzwerkgeräte: CPU', '0 = aus, pro Gerät änderbar', '%', 0, 100, 'network'],
  ['netMem', 'Netzwerkgeräte: RAM', '0 = aus, pro Gerät änderbar', '%', 0, 100, 'network'],
  ['netTemp', 'Netzwerkgeräte: Temperatur', 'Wärmster Sensor, 0 = aus, pro Gerät änderbar', '°C', 0, 120, 'network'],
  ['netToner', 'Drucker: Toner und Tinte', 'Ab diesem Rest, 0 = aus, pro Gerät änderbar', '%', 0, 100, 'network'],
  ['backupDays', 'Backup zu alt', 'Nach so vielen Tagen ohne neues Backup, 0 = aus', 'Tage', 0, 365, 'proxmox'],
  ['diskWear', 'SSD verschlissen', 'Ab dieser restlichen Lebensdauer, 0 = aus', '%', 0, 100, 'proxmox'],
  ['warrantyDays', 'Garantie-Warnung', 'So viele Tage vor Ablauf', 'Tage', 1, 365, 'inventory'],
  ['certDays', 'Zertifikats-Warnung', 'So viele Tage vor Ablauf, 0 = aus', 'Tage', 0, 90, 'services'],
];
export const offered = (list) => list.filter(([, , , on]) => (typeof on === 'function' ? on() : moduleOn(on)));
const thresholds = () => (isAdmin() ? THRESHOLDS.filter((t) => moduleOn(t[6])) : []);

/** for the search in the settings: is this card there? */
export const alertCards = {
  Homelab: () => offered(HOMELAB).length > 0,
  Netzwerkgeräte: () => moduleOn('network'),
  Gruppen: () => isAdmin() && moduleOn('network'),
  Kalender: () => moduleOn('planner'),
  Medien: () => offered(MEDIA).length > 0,
  Schwellenwerte: () => thresholds().length > 0,
};

/** what the server has to change: only the fields that are different, `groups` as { id: on } */
export const alertChanges = (now, saved) => Object.fromEntries(Object.entries(now).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(saved[k])));

const clock = (h) => `${String(h).padStart(2, '0')}:00`;
const sendTest = (path) => api.post(path).then(() => toast('Erinnerung verschickt')).catch((e) => toast(e.message, true));

function Hour({ value, onChange }) {
  return <select value={value} onChange={(e) => onChange(Number(e.target.value))} aria-label="Uhrzeit" style={{ width: 'auto' }}>{hourOptions}</select>;
}

/** `value`: the alerts part of the settings as it is edited, `set(key, value)` changes it */
export default function AlertSettings({ saved, value: v, set, mailOk, onGroups }) {
  const { alertInfo: info, notifyGroups: groups } = saved;
  const pushOk = !!saved.ntfy.topic;
  const network = moduleOn('network');
  const groupOn = (g) => v.groups?.[g.id] ?? g.on;
  const setGroup = (g, on) => {
    const next = { ...v.groups, [g.id]: on };
    if (on === g.on) delete next[g.id];
    set('groups', Object.keys(next).length ? next : undefined);
  };
  const some = !network || v.devices === 'groups';
  const mine = groups.filter(groupOn);
  const mailServer = saved.smtp.host || saved.smtp.ready;

  const row = ([key, title, description]) => <ToggleRow key={key} title={title} description={description} value={v[key]} onChange={(on) => set(key, on)} />;
  const status = (list) => {
    if (list.length < 2) return null;
    const keys = list.map(([key]) => key);
    const n = keys.filter((k) => v[k]).length;
    return (
      <>
        <Pill info={{ tone: n ? 'ok' : 'off', text: `${n} von ${keys.length} an` }} />
        {keys.length > 2 && <button type="button" className="btn sm ghost" onClick={() => keys.forEach((k) => set(k, !n))}>{n ? 'Alle aus' : 'Alle an'}</button>}
      </>
    );
  };

  const homelab = offered(HOMELAB);
  const media = offered(MEDIA);
  const security = [
    ['loginAlerts', 'Anmeldungen', `Von einer neuen IP-Adresse, nach Fehlversuchen gesperrt oder Zwei-Faktor geändert, ${isAdmin() ? 'bei allen Konten' : 'nur bei deinem eigenen Konto'}`],
    ...(isAdmin() ? [['ownBackup', 'Backup von Nexus', 'Fehlgeschlagen / läuft wieder']] : []),
  ];
  const calendar = [
    ['eventReminders', 'Erinnerungen an Termine', 'Zu der Zeit, die am Termin eingestellt ist'],
    ['taskReminders', 'Erinnerungen an Aufgaben', 'Zu der Zeit, die an der Aufgabe eingestellt ist, auch bei Fristen von Briefen'],
    ['events', 'Termine mit dir', 'Jemand trägt dich bei einem Termin ein, verschiebt ihn oder sagt ihn ab'],
    ['tasks', 'Aufgaben für dich', 'Jemand weist dir eine Aufgabe zu'],
    ['summary', 'Zusammenfassung am Morgen', <>Ab {clock(info.summaryHour)} Uhr, was heute ansteht. Die Uhrzeit steht unter <Link to="/settings/planner#zusammenfassung">Planer & Kalender</Link></>],
    ...(info.waste ? [['wasteReminder', 'Müllabfuhr', <>Am Vorabend ab {clock(info.wasteHour)} Uhr. Die Uhrzeit steht unter <Link to="/settings/planner#muellabfuhr">Planer & Kalender</Link></>]] : []),
  ];
  const daily = [
    ...(moduleOn('finance') ? [['financeReminder', 'Ausgaben eintragen', 'Wöchentliche Erinnerung, deine Ausgaben in Finanzen zu erfassen']] : []),
    ...(moduleOn('travel') ? [['travelReminders', 'Reisen', 'Am Abend vorher: Abreise, Check-in, Flüge und Züge, offene Packliste']] : []),
    ['shares', 'Geteiltes', `Jemand teilt ${['ein Dashboard', moduleOn('travel') && 'eine Reise', moduleOn('food') && 'eine Einkaufsliste'].filter(Boolean).join(', ').replace(/, ([^,]*)$/, ' oder $1')} mit dir`],
    ...(moduleOn('wishlist') ? [['wishPrices', 'Wunschpreise', 'Ein Wunsch kostet nur noch so viel, wie du eingetragen hast']] : []),
    // things are handed out to everybody, not only to those who see the inventory
    ...(!isDisabled('inventory') ? [['lent', 'Ausgeliehenes', 'Du bekommst etwas aus dem Inventar, die Rückgabe ändert sich oder ist überfällig']] : []),
  ];
  const daySelect = (
    <select value={v.financeReminderDay} onChange={(e) => set('financeReminderDay', Number(e.target.value))} aria-label="Wochentag" style={{ width: 'auto' }}>
      {weekdays.map((d, i) => <option key={d} value={i}>{d}</option>)}
    </select>
  );
  const times = {
    financeReminder: v.financeReminder && (
      <SetRow key="financeAt" title="Erinnerung am" description="Tag und Uhrzeit der Finanz-Erinnerung">
        <span className="row" style={{ gap: 6 }}>
          {daySelect}
          <Hour value={v.financeReminderHour} onChange={(h) => set('financeReminderHour', h)} />
          <button type="button" className="btn sm" onClick={() => sendTest('/api/finance/reminder/test')}>Test</button>
        </span>
      </SetRow>
    ),
    travelReminders: v.travelReminders && (
      <SetRow key="travelAt" title="Reise-Erinnerung ab" description="Uhrzeit am Vortag">
        <span className="row" style={{ gap: 6 }}>
          <Hour value={v.travelReminderHour} onChange={(h) => set('travelReminderHour', h)} />
          <button type="button" className="btn sm" onClick={() => sendTest('/api/travel/reminder/test')}>Test</button>
        </span>
      </SetRow>
    ),
  };
  const quiet = !v.email && !v.ntfy;

  return (
    <>
      <SetCard title="Kanäle" description={<>Was dir gemeldet wird und wohin, stellst du hier für dich ein. Andere Benutzer haben ihre eigene Auswahl.{isAdmin() && <> Störungen für das ganze Team schickst du unter <Link to="/settings/channels">Teams & Slack</Link> in einen Kanal.</>}</>}>
        <div className="set-rows">
          <SetRow title="Dashboard" description="Welche Einträge in der Liste „Meldungen“ stehen">
            <select value={v.dashboard} onChange={(e) => set('dashboard', e.target.value)} aria-label="Meldungen auf dem Dashboard" style={{ width: 'auto' }}>
              <option value="chosen">Nur Eingeschaltetes</option>
              <option value="all">Alles, was ich sehen darf</option>
            </select>
          </SetRow>
          <ToggleRow title="E-Mail" value={v.email} onChange={(on) => set('email', on)}
            description={mailOk ? `An ${saved.smtp.to}` : <>{mailServer ? 'Es ist noch kein Empfänger eingetragen.' : 'Es ist noch kein Mailserver eingerichtet.'} {(isAdmin() || !saved.smtp.to) && <Link to="/settings/email">Einrichten</Link>}</>} />
          <ToggleRow title="Push (ntfy)" value={v.ntfy} onChange={(on) => set('ntfy', on)}
            description={pushOk ? `Thema ${saved.ntfy.topic.slice(0, 16)}…` : <>ntfy ist noch nicht eingerichtet. <Link to="/settings/push">Einrichten</Link></>} />
        </div>
        {quiet && (
          <p className="hint">
            {mine.length > 0 && mailOk ? 'Solange beides aus ist, bekommst du nur die Meldungen zu Geräten deiner Gruppen per E-Mail. Alles andere steht nur auf dem Dashboard.'
              : 'Solange beides aus ist, stehen Meldungen nur auf dem Dashboard.'}
          </p>
        )}
      </SetCard>

      {homelab.length > 0 && (
        <SetCard title="Homelab" status={status(homelab)} description="Wenn etwas ausfällt oder sich ändert.">
          <div className="set-rows">{homelab.map(row)}</div>
        </SetCard>
      )}

      {(network || groups.length > 0) && (
        <SetCard title="Netzwerkgeräte" status={status(DEVICES)} description={network ? 'Zu allen Geräten oder nur zu denen in bestimmten Gruppen.' : 'Zu den Geräten der Gruppen, in die dich ein Admin aufgenommen hat.'}>
          <div className="set-rows">
            {network && (
              <SetRow title="Meldungen zu">
                <select value={v.devices} onChange={(e) => set('devices', e.target.value)} aria-label="Zu welchen Geräten" style={{ width: 'auto' }}>
                  <option value="all">Allen Geräten</option>
                  <option value="groups">Bestimmten Gruppen</option>
                </select>
              </SetRow>
            )}
            {some && groups.map((g) => (
              <ToggleRow key={g.id} title={g.name} description={counted(g.devices, 'Gerät', 'Geräte')} label={`Gruppe ${g.name}`} value={groupOn(g)} onChange={(on) => setGroup(g, on)} />
            ))}
            {some && network && <ToggleRow title="Geräte ohne Gruppe" description={counted(info.ungrouped, 'Gerät', 'Geräte')} value={v.ungrouped} onChange={(on) => set('ungrouped', on)} />}
            {some && !mine.length && !(network && v.ungrouped) && (
              <div className="set-row"><span className="set-row-text"><small className="warn-text">{groups.length ? 'Es ist keine Gruppe an' : 'Es gibt noch keine Gruppe'}, deshalb bekommst du keine Meldungen zu Geräten.</small></span></div>
            )}
            <RowsHead>Was gemeldet wird</RowsHead>
            {DEVICES.map(row)}
          </div>
        </SetCard>
      )}
      {alertCards.Gruppen() && <NotifyGroups onChange={onGroups} />}

      <SetCard title="Sicherheit" status={status(security)}>
        <div className="set-rows">{security.map(row)}</div>
      </SetCard>

      {alertCards.Kalender() && (
        <SetCard title="Kalender" status={status(calendar)} description="Termine und Aufgaben aus dem Planer. Erinnerungen und Zusammenfassung kommen nur per E-Mail oder Push.">
          <div className="set-rows">{calendar.map(row)}</div>
          {quiet && calendar.some(([k]) => k !== 'events' && k !== 'tasks' && v[k]) && <p className="hint warn-text">E-Mail und Push sind aus, deshalb kommen gerade keine Erinnerungen.</p>}
        </SetCard>
      )}

      {daily.length > 0 && (
        <SetCard title="Alltag" status={status(daily)}>
          <div className="set-rows">{daily.flatMap((x) => [row(x), times[x[0]]])}</div>
        </SetCard>
      )}

      {media.length > 0 && (
        <SetCard title="Medien" status={status(media)}>
          <div className="set-rows">{media.map(row)}</div>
        </SetCard>
      )}

      {thresholds().length > 0 && (
        <SetCard title="Schwellenwerte" description="Ab wann Nexus warnt. Diese Werte gelten für alle Benutzer.">
          <div className="set-rows">
            {thresholds().map(([key, title, description, unit, min, max]) => (
              <NumberRow key={key} title={title} description={description} unit={unit} min={min} max={max} value={v[key]} onChange={(n) => set(key, n)} />
            ))}
          </div>
        </SetCard>
      )}
    </>
  );
}
