# Nexus

[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/Majesto1423/nexus-homelab/badge)](https://scorecard.dev/viewer/?uri=github.com/Majesto1423/nexus-homelab)

Dokumentation, Monitoring und Verwaltung für Homelab und mehr: Proxmox-Monitoring mit VM-Steuerung, Dienste mit Uptime-Checks und Einbettung, visueller Serverschrank, Dokumentation mit PDF-Export, Netzwerk/IP-Doku mit Überwachung per Ping und SNMP, automatischem Netzplan, Internet-Überwachung und UniFi-Anschluss, Inventar, Dateiablage und E-Mail-Benachrichtigungen.

Das Dashboard stellst du dir selbst zusammen: mehrere Unter-Dashboards als Reiter, darauf Module und Kennzahlen, die du auf einem Raster verschiebst und an Ecke oder Kante auf jede Größe ziehst.

![Dashboard mit Kennzahlen, Terminen, Proxmox-Cluster, Meldungen, Wetter, Verfügbarkeit und Netzplan](docs/screenshots/dashboard.webp)

<details>
<summary><b>Mehr Bilder</b></summary>

| | |
|---|---|
| **Proxmox**<br>![Proxmox-Cluster mit VMs und Containern](docs/screenshots/proxmox.webp) | **Serverschrank**<br>![Serverschrank mit Geräten und Kabeln](docs/screenshots/serverschrank.webp) |
| **Planer**<br>![Wochenansicht mit Aufgaben und Terminen](docs/screenshots/planer.webp) | **Essen**<br>![Wochenplan mit Rezepten](docs/screenshots/essen.webp) |
| **Reisen**<br>![Reiseplan mit Karte](docs/screenshots/reisen.webp) | **Dunkles Design**<br>![Dashboard im dunklen Design](docs/screenshots/dashboard-dunkel.webp) |

<p>
<img src="docs/screenshots/handy-dashboard.webp" width="260" alt="Dashboard am Handy">
<img src="docs/screenshots/handy-einkauf.webp" width="260" alt="Einkaufsliste am Handy">
</p>

</details>

Alle Bilder zeigen erfundene Beispieldaten. Kartendaten: © [OpenStreetMap-Mitwirkende](https://www.openstreetmap.org/copyright).

> **Gut zu wissen**
> - Die Oberfläche gibt es bisher nur auf Deutsch, Feiertage und Müllabfuhr nur für Deutschland.
> - Es gibt mehrere [Benutzer](#benutzer) mit eigenen Daten und Rechten pro Modul. Wer Admin ist oder an den Server kommt, kann über das Backup aber an alle Daten.
> - Nexus ist für das Heimnetz gedacht. Gib es nicht direkt ins Internet frei, sondern nutze unterwegs ein VPN.
> - Zugangsdaten zu deinen Diensten liegen unverschlüsselt in den Datenbanken unter `data/`. Schütze den Ordner `data/` entsprechend und [verschlüssele deine Backups](#backup).
> - Einige Datenquellen sind nur für private Nutzung kostenlos. Für den Einsatz im Betrieb siehe [In der Firma](#in-der-firma).
> - Sicherheitslücken bitte nicht öffentlich melden, sondern wie in [SECURITY.md](SECURITY.md) beschrieben.

## Installation

Voraussetzung ist ein Linux-Server oder eine VM mit 64 Bit (x86-64 oder ARM64, also auch ein Raspberry Pi 4 oder 5 mit 64-Bit-System). Auf Debian und Ubuntu installiert das Skript Docker gleich mit:

```bash
git clone https://github.com/Majesto1423/nexus-homelab.git
cd nexus-homelab
sudo bash install.sh
```

Wenn Docker schon läuft, geht es im geklonten Ordner auch von Hand:

```bash
cp .env.example .env        # Port, Zeitzone, Benutzer anpassen
mkdir -p data/caddy         # vorher anlegen, sonst gehört der Ordner root
docker compose up -d
```

Nexus kommt dabei als fertiges Image von GitHub (`ghcr.io/majesto1423/nexus-homelab`), gebaut aus dem Code in diesem Repository. Wer es lieber selbst baut, liest [Selbst bauen](#selbst-bauen).

Danach im Browser `http://<IP-des-Servers>` öffnen und **gleich** das Admin-Konto anlegen: Bis dahin kann das jeder im Netz tun. Danach fragt Nexus, welche [Module](#module) du nutzen möchtest. Adressen und Schlüssel deiner Dienste trägst du unter *Einstellungen* ein. Alles ist optional.

## Module

Nexus bringt 18 Module mit: Planer, Finanzen, Essen, Wunschliste, Reisen, Tagebuch, Fotos, Filme & Serien, Spiele, Musik, Zeichnen, Proxmox, Dienste, Netzwerk, Serverschrank, Inventar, Dokumente und Dateien. Beim ersten Start wählst du aus, was du brauchst, auf Wunsch mit einem Klick nur Homelab, nur Alltag oder eine Auswahl für Unternehmen:

![Auswahl der Module beim ersten Start](docs/screenshots/auswahl.webp)

Später schaltest du Module unter *Einstellungen → Module* ein oder aus, ohne neu zu installieren. Ein ausgeschaltetes Modul verschwindet aus Seitenleiste, Suche, Dashboard und Einstellungen, und seine Prüfungen und Meldungen pausieren. Gelöscht wird nichts: Nach dem Einschalten ist alles wieder da.

![Module ein- und ausschalten](docs/screenshots/module.webp)

## Bedienung

| Aufgabe | Befehl (im Projektordner) |
|---|---|
| Status / Logs | `docker compose ps` · `docker compose logs -f` |
| Neu starten | `docker compose restart` |
| Stoppen | `docker compose down` |

Beim Stoppen lässt Nexus laufende Anfragen noch bis zu 10 Sekunden zu Ende laufen und schließt seine Datenbanken sauber.

Für Überwachungswerkzeuge wie Uptime Kuma gibt es `http://<IP-des-Servers>/api/health`. Die Adresse braucht keine Anmeldung. Sie antwortet mit 200, wenn die Datenbank beschreibbar ist und genug Platz frei ist, sonst mit 503.

## Aktualisieren

Im geklonten Ordner auf dem Server:

```bash
./update.sh
```

Das Skript holt die neuen Dateien (`git pull`), lädt die neue Version von Nexus (`docker compose pull`), startet sie (`docker compose up -d --build`) und räumt alte Images von Nexus weg. Schlägt ein Schritt fehl, hört es dort auf. Nexus ist dabei nur ein paar Sekunden weg. Deine Daten in `data/` und deine Einstellungen in `.env` bleiben erhalten.

`update.sh` gibt es seit Version 1.9.2. Von einer älteren Version aus holst du es beim ersten Mal so:

```bash
git pull && ./update.sh
```

Soll das Update aus jedem Ordner gehen, leg einmal im Ordner von Nexus einen Befehl dafür an. Danach reicht `nexus-update`:

```bash
sudo ln -s "$PWD/update.sh" /usr/local/bin/nexus-update
```

> **Bis Version 1.6 wurde Nexus auf deinem Server gebaut**, ab 1.7.0 kommt es fertig von GitHub. Der Wechsel passiert beim ersten Update von selbst, danach räumt `docker image prune` das alte Image weg. Hast du den Code von Nexus selbst geändert, steig vorher auf [Selbst bauen](#selbst-bauen) um, sonst läuft danach das offizielle Image ohne deine Änderungen.

**Vorher sichern:** Lade unter *Einstellungen → Backup* mit *Alles herunterladen* ein vollständiges [Backup](#backup) herunter (ab Version 26.12.2). Oder halte Nexus mit `docker compose stop` an und kopiere den Ordner `data/`.

Wenn etwas klemmt:

- *permission denied* bei Docker: einmal ab- und wieder anmelden oder `sudo` voranstellen.
- *Your local changes would be overwritten*: Du hast Dateien von Nexus geändert. Mit `git stash` legst du deine Änderungen beiseite, mit `git stash pop` holst du sie nach dem Update zurück.
- *Nexus meldet sich nicht als bereit*: `docker compose logs --tail 50` zeigt, woran es liegt.
- Selbst gebaute alte Images belegen Platz: `docker image prune` räumt sie auf.
- *manifest unknown* oder *no matching manifest*: Die Version gibt es (noch) nicht als Image, oder dein Rechner ist kein 64-Bit-System. Prüfe `NEXUS_VERSION` in `.env` oder baue selbst.

### Version festlegen

Versionen heißen nach Jahr, Monat und laufendem Update: 26.12.1 ist das erste Update nach diesem Schema im Dezember 2026. Die Versionen davor gehen bis 1.10.0.

Ohne Angabe nimmt Nexus immer die neueste Version. Mit `NEXUS_VERSION=1.7.0` in `.env` bleibt es auf dieser, bis du die Zahl änderst und `docker compose up -d` ausführst. So kommst du auch auf eine ältere Version zurück, aber nur, wenn die neuere die Datenbank nicht umgebaut hat. Steht in der [Änderungsliste](CHANGELOG.md) nichts davon, geht es. Sonst brauchst du dafür das Backup von vorher.

### Selbst bauen

Nach eigenen Änderungen am Code, oder wenn es für deinen Rechner kein Image gibt, baust du Nexus aus diesem Ordner. Trag dafür einmal `COMPOSE_FILE=docker-compose.yml:docker-compose.build.yml` in `.env` ein. Danach baut `docker compose up -d --build` deine Version, und auch `./update.sh` baut neu, statt das fertige Image zu laden. Das dauert jedes Mal ein paar Minuten.

**Neue Versionen** zeigt Nexus unter *Einstellungen → Updates* an, zusammen mit den Neuerungen. Dafür liest es einmal am Tag die [Änderungsliste](CHANGELOG.md) und die veröffentlichten Versionen von GitHub. Gemeldet wird eine Version erst, wenn ihr Image fertig ist. Über deine Installation wird dabei nichts übertragen, GitHub sieht nur deine öffentliche IP-Adresse. Wer das nicht möchte, schaltet *Täglich nach Updates suchen* dort aus.

Die Android-App zeigt die Oberfläche vom Server und ist damit automatisch aktuell. Neu bauen musst du sie nur, wenn sich im Ordner `app/` etwas geändert hat.

## Einstellungen in `.env`

| Name | Standard | Wofür |
|---|---|---|
| `NEXUS_PORT` | `80` | Port, unter dem Nexus erreichbar ist |
| `NEXUS_VERSION` | `latest` | feste Version, siehe [Version festlegen](#version-festlegen) |
| `COMPOSE_FILE` | – | `docker-compose.yml:docker-compose.build.yml` zum [Selbst bauen](#selbst-bauen) |
| `TZ` | `Europe/Berlin` | Zeitzone |
| `PUID` / `PGID` | `1000` | Besitzer des Ordners `data/` |
| `TRUSTED_PROXIES` | – | Adresse deines eigenen Reverse-Proxys |
| `NEXUS_SUBNET` | `172.29.71.0/24` | internes Docker-Netz |

## Benutzer

Unter *Einstellungen → Benutzer* legst du weitere Konten an. Für jedes Konto stellst du pro Modul ein: **Kein Zugriff**, **Ansehen** oder **Bearbeiten**. Was jemand nicht sehen darf, taucht bei ihm weder in der Seitenleiste noch in Suche, Dashboard oder Meldungen auf. Admins dürfen alles und verwalten als Einzige die Anschlüsse, Module, Backups und Konten.

| Für alle gleich | Für jeden eigen |
| --- | --- |
| Planer, Fotos, Proxmox, Dienste, Netzwerk, Serverschrank, Inventar, Dokumentation, Home Assistant | Finanzen, Essen, Wunschliste, Reisen, Tagebuch, Filme & Serien, Spiele, Musik, Zeichnen, Briefe, dazu Dashboard, Design, Notizen und Meldungen |

- **Dateien:** Jeder hat eigene Dateien. Dazu gibt es den Ordner „Gemeinsam“ für alle, die Dateien nutzen dürfen.
- **Planer:** Aufgaben und Termine lassen sich auf „Nur für mich sichtbar“ stellen. Beides kannst du außerdem Benutzern zuweisen. Sie bekommen eine Meldung, sehen den Eintrag auch dann, wenn er privat ist, und nur sie werden daran erinnert. Private Aufgaben können die Zugewiesenen bearbeiten und abhaken, löschen kannst nur du sie. Tags ordnen Aufgaben einem Thema zu und gelten für alle. Aufgaben aus Briefen, Reisen und Tagebuch sind immer privat und lassen sich nicht zuweisen.
- **Dashboards:** Über *Teilen* gibst du ein einzelnes Dashboard für andere frei, auf Wunsch auch zum Ändern. Bei ihnen erscheint es als weiterer Reiter, den jeder bei sich an eine andere Stelle schieben kann. Geteilt wird nur, welche Module wo liegen: Jeder sieht darauf die Module, die sein Konto öffnen darf, und bei privaten Modulen wie Finanzen seine eigenen Daten. Wer etwas ändert, ändert es für alle. Wer es nur für sich anders haben möchte, legt sich eine Kopie an.
- **Reisen und Einkaufslisten** sieht erst einmal nur, wer sie angelegt hat. Über *Teilen* gibst du eine einzelne Reise oder Liste für andere frei, auf Wunsch auch zum Ändern. Wer einen geteilten Einkauf abschließt, bucht ihn in die eigenen Finanzen.
- **Fremde Kalender:** Unter *Einstellungen → Planer & Kalender* bindest du Kalender aus Google, Apple, Outlook oder Nextcloud über ihre iCal-Adresse ein. Nexus ruft sie alle zwei Stunden ab und ändert dort nichts. Sehen kannst sie nur du.
- **Eigene Anschlüsse:** AirTrail, Jellyfin, Steam und Spotify verbindet jeder mit seinem eigenen Konto. Für Steam braucht jeder einen eigenen Web-API-Schlüssel. Bei Spotify musst du jede weitere Person in deiner Spotify-App unter *User Management* eintragen.

Beim Update von einer Version vor 1.5.0 wird das vorhandene Konto Admin und behält alle Daten. Vorher legt Nexus eine Kopie der Datenbank als `data/homelab.db.bak-before-accounts` an.

### Gruppen

Eine Gruppe wie „Büro“ oder „Kinder“ gibt allen Mitgliedern dieselben Rechte. Eigene Rechte und die aus Gruppen ergänzen sich, es gilt jeweils die höhere Stufe. Admin wird man nicht über eine Gruppe, das stellst du immer am Konto selbst ein.

### E-Mail-Adresse und Einladung

Bei jedem Konto lässt sich eine E-Mail-Adresse eintragen, an sie gehen die Meldungen dieser Person. Ihre eigene Adresse kann jede Person auch selbst unter *Einstellungen → E-Mail* ändern.

Neue Konten lädst du per E-Mail ein: Die Person bekommt einen Link und legt darüber ihr Passwort fest. Er gilt 7 Tage und nur einmal. Er führt zu der Adresse, unter der du Nexus beim Einladen geöffnet hast, die Person muss sie also erreichen können. Lässt sich die E-Mail nicht verschicken, zeigt Nexus dir den Link zum Weitergeben. Ohne Mailserver (*Einstellungen → E-Mail*) legst du das Passwort selbst fest.

### Meldungen

Was gemeldet wird und wohin, stellt jede Person unter *Einstellungen → Meldungen* für sich ein. Zur Auswahl steht, was ihr Konto sehen darf, zum Beispiel Dienste, Proxmox, Internet oder Netzwerkgeräte. Anmeldungen am eigenen Konto kann sich jeder melden lassen, Admins die an allen Konten.

- **Kanäle:** E-Mail, Push und die Liste auf dem Dashboard.
- **Netzwerkgeräte:** Meldungen zu allen Geräten oder nur zu bestimmten [Benachrichtigungsgruppen](#benachrichtigungsgruppen).
- **Kalender:** Erinnerungen an Termine und Aufgaben, Termine mit anderen, zugewiesene Aufgaben, die Zusammenfassung am Morgen und die Müllabfuhr lassen sich einzeln ausschalten.
- **Am Anfang** ist bei Admins fast alles an. Alle anderen bekommen, was sie selbst betrifft, und die Meldungen ihrer Benachrichtigungsgruppen. Den Rest schalten sie selbst ein.

Die Schwellenwerte, etwa ab wann ein Speicher als voll gilt, sind für alle gleich. Ändern können sie nur Admins.

### Teams, Slack und andere Programme

Unter *Einstellungen → Teams & Slack* schickt Nexus Störungen in einen Kanal, den das ganze Team liest. Für jeden Kanal wählen Admins aus, was dort ankommt, bei Netzwerkgeräten auf Wunsch nur die aus bestimmten [Benachrichtigungsgruppen](#benachrichtigungsgruppen). Das ist unabhängig davon, was einzelne Personen für sich eingestellt haben. Persönliche Meldungen wie Termine landen nie in einem Kanal.

- **Microsoft Teams:** Leg beim Kanal über *… → Workflows* einen Webhook an, mit der Vorlage „Send webhook alerts to a channel“. Die früheren Webhooks über „Connectors“ hat Microsoft im Mai 2026 abgeschaltet.
- **Slack:** Leg unter [api.slack.com/apps](https://api.slack.com/apps) eine App mit *Incoming Webhooks* an.
- **Anderes Programm:** Nexus schickt jede Meldung einzeln als JSON per POST, zum Beispiel an ein Ticketsystem oder n8n. Ein Schlüssel geht auf Wunsch als `Authorization: Bearer …` mit.

```json
{
  "id": "0d4c1f0e-6b0b-4b52-9d0e-0c9f3a1f7a55",
  "app": "Nexus",
  "event": "deviceDown",
  "level": "error",
  "source": "Netzwerk",
  "title": "Fehler · Netzwerk",
  "message": "\"switch-1\" ist nicht erreichbar",
  "time": "2026-12-29T09:15:00.000Z",
  "devices": [{ "id": 3, "name": "switch-1", "ip": "10.0.0.2", "groups": ["Büro"] }]
}
```

`level` ist `error`, `warning` oder `ok` (wieder in Ordnung), beim Testen `test`. `devices` ist bei allem leer, was kein Netzwerkgerät betrifft.

Ist die Gegenstelle nicht erreichbar, versucht Nexus es rund 50 Minuten lang wieder, bei anderen Programmen immer mit derselben `id`. Ein Neustart von Nexus verwirft, was noch wartet. Teams und Slack begrenzen die Zahl der Nachrichten, deshalb fasst Nexus dort zusammen, was gleichzeitig passiert. Bisher sind Teams und Slack nur mit nachgebauten Diensten getestet. Klappt etwas nicht, melde es bitte auf GitHub.

### Zwei-Faktor-Pflicht

Jede Person kann die Zwei-Faktor-Anmeldung unter *Einstellungen → Sicherheit* selbst einschalten. Unter *Einstellungen → Benutzer* machst du sie zur Pflicht, für Admins oder für alle. Wer sie noch nicht hat, richtet sie bei der nächsten Anmeldung ein und kommt vorher nicht weiter.

### Anmeldung mit dem Firmenkonto

Nexus kann sich mit jedem Anmeldedienst verbinden, der OpenID Connect spricht, zum Beispiel Microsoft Entra ID, Google Workspace, Keycloak, Authentik oder Authelia.

1. Beim Anmeldedienst eine Anwendung vom Typ *Web* anlegen und als Rückleitungs-Adresse (Redirect-URI) `https://<Adresse von Nexus>/api/auth/sso/callback` eintragen. Die meisten Dienste verlangen dafür [HTTPS](#https).
2. In Nexus unter *Einstellungen → Firmenkonto* die Adresse des Dienstes (Issuer), Client-ID, Client-Secret und die Adresse von Nexus eintragen und *Verbindung testen*.
3. Einschalten, speichern und das eigene Konto unter *Einstellungen → Sicherheit* verbinden.

Gut zu wissen:

- Ein bestehendes Konto ordnet Nexus nie von selbst über Namen oder E-Mail-Adresse zu. Jede Person verbindet ihres unter *Sicherheit*. Auf Wunsch legt Nexus für alle anderen bei der ersten Anmeldung ein neues Konto an.
- Gruppen des Dienstes lassen sich Nexus-Gruppen zuordnen. Abgeglichen wird das bei jeder Anmeldung.
- Passwörter lassen sich abschalten. Admins behalten ihres, damit sie auch hineinkommen, wenn der Dienst ausfällt.
- Die Zwei-Faktor-Pflicht von Nexus gilt für diese Anmeldung nicht, darüber entscheidet der Anmeldedienst.
- Die Android-App kann das Firmenkonto nicht nutzen, dort braucht es ein Passwort.

### Protokoll

Unter *Einstellungen → Protokoll* sehen Admins, wer was geändert hat: Anmeldungen, Benutzer, Einstellungen und alles, was für alle gleich ist, zum Beispiel ein gelöschtes Dokument oder eine gestoppte VM. Private Daten stehen dort nicht, von Passwörtern nur, dass sie geändert wurden. Die Einträge lassen sich durchsuchen, filtern und als CSV herunterladen. Nexus hebt sie ein Jahr auf, einstellbar sind 30 Tage bis 10 Jahre. Im Protokoll stehen Benutzernamen und IP-Adressen, denk im Betrieb an den Datenschutz.

### Ausgesperrt

Fehlt jemandem das Passwort oder das Handy mit den Codes, setzt ein Admin beides unter *Einstellungen → Benutzer* zurück. Ist es der einzige Admin, geht es auf dem Server, im Ordner von Nexus. `admin` steht für den Benutzernamen.

Zwei-Faktor-Anmeldung ausschalten:

```bash
docker compose exec homelab node -e "require('better-sqlite3')('/data/homelab.db').prepare('UPDATE users SET totp_secret = NULL, totp_pending = NULL, totp_last = NULL, recovery_codes = NULL WHERE username = ?').run('admin')"
```

Neues Passwort setzen:

```bash
docker compose exec homelab node -e "require('better-sqlite3')('/data/homelab.db').prepare('UPDATE users SET password_hash = ? WHERE username = ?').run(require('bcryptjs').hashSync('neues-passwort', 12), 'admin')"
```

## In der Firma

Beim ersten Start oder später unter *Einstellungen → Module* schaltet *Unternehmen* alles aus, was im Betrieb selten gebraucht wird. Unter *Einstellungen → Name & Firma* bekommt Nexus einen eigenen Namen und ein eigenes Logo, auf Wunsch auch ein Bild als Signatur unter allen E-Mails. Dort gibst du auch an, dass Nexus in einer Firma läuft. Das ist wichtig, weil einige Datenquellen nur für private Nutzung kostenlos sind (Stand Dezember 2026, maßgeblich sind die Bedingungen der Anbieter):

| Quelle | In der Firma |
|---|---|
| Open-Meteo (Wetter) | nur mit einem Schlüssel aus einem bezahlten Tarif, einzutragen unter *Name & Firma* |
| IMDb (Bewertungen) | nicht erlaubt, Nexus lädt sie dann nicht |
| TMDB (Filme & Serien) | nur nach einer Vereinbarung mit TMDB |
| IGDB (Spiele) | nur nach einer Vereinbarung mit IGDB |

Mehr für den Betrieb: [Gruppen](#gruppen), [Meldungen](#meldungen), [Teams und Slack](#teams-slack-und-andere-programme), [Zwei-Faktor-Pflicht](#zwei-faktor-pflicht), [Anmeldung mit dem Firmenkonto](#anmeldung-mit-dem-firmenkonto), [Protokoll](#protokoll) und [Inventar](#inventar) mit Ausgabe an Mitarbeiter.

## HTTPS

Nexus selbst spricht nur HTTP. Für HTTPS stellst du einen Reverse-Proxy davor (Zoraxy, Nginx Proxy Manager, Traefik, Caddy …), leitest ihn auf `http://<IP-des-Servers>` weiter und trägst seine Adresse als `TRUSTED_PROXIES` in `.env` ein, zum Beispiel `192.168.1.5/32`. Nur dann sieht Nexus die echten Client-Adressen, die es für die Anmeldesperre und die Begrenzung der Anfragen braucht. WebSockets müssen erlaubt sein.

## Papierkorb und frühere Fassungen

Gelöschte Dokumente, Dateien, Briefe und Zeichnungen liegen 30 Tage im Papierkorb. Du findest ihn auf der jeweiligen Seite oben rechts. Dokumente und Dateien aus „Gemeinsam“ holt jeder zurück, der sie bearbeiten darf, endgültig löscht sie nur ein Admin.

Frühere Fassungen gibt es zusätzlich:

- **Dokumente:** Während du schreibst, merkt sich Nexus höchstens alle zehn Minuten den Stand davor, bis zu 50 je Dokument. Über *Frühere Fassungen* siehst du sie an und holst sie zurück.
- **Dateien:** Lädst du eine Datei hoch, die es dort schon gibt, fragt Nexus, ob es sie ersetzen oder beide behalten soll. Von einer ersetzten Datei bleiben bis zu 10 ältere Fassungen, 90 Tage lang.

## Daten & Backup

Alles liegt im Ordner `data/`:

- `homelab.db`: gemeinsame Datenbank mit Konten, Planer, Dokumenten, Rack, Inventar, Netzwerk, Diensten und Einstellungen
- `users/<Nummer>/`: private Datenbank (`personal.db`), private Dateien und Papierkorb eines Benutzers
- `files/`, `trash/`, `versions/`: Dateien des ersten Benutzers, sein Papierkorb und frühere Fassungen
- `shared/`, `shared-trash/`, `shared-versions/`: dasselbe für den Ordner „Gemeinsam“
- `images/`, `inventory-files/`: Bilder in Dokumenten und Anhänge im Inventar
- `imdb.db`: IMDb-Bewertungen für *Filme & Serien*. Wird täglich neu geladen und muss nicht gesichert werden
- `media-cache/`: zwischengespeicherte Poster (höchstens etwa 400 MB). Kann gelöscht werden
- `backups/`: Backups, solange kein anderes Ziel eingestellt ist

### Backup

Unter *Einstellungen → Backup* sichert Nexus alles in eine Datei: Datenbanken, Dateien, Briefe, Bilder, Zeichnungen und die gespeicherten Zugangsdaten. Das geht auf Knopfdruck oder täglich oder wöchentlich von selbst. Schlägt es fehl, bekommen die Admins eine Meldung. Nicht dabei sind `.env` und eigene Änderungen an den Docker-Dateien.

Verschlüsselt ist ein Backup ohne das Backup-Passwort wertlos, auch für dich. Bewahre das Passwort außerhalb von Nexus auf.

**Auf ein NAS sichern:** Binde die Freigabe auf dem Docker-Server ein, zum Beispiel unter `/mnt/nas`, und reiche den Ordner an Nexus weiter. Dafür legst du neben `docker-compose.yml` die Datei `docker-compose.override.yml` an:

```yaml
services:
  homelab:
    volumes:
      - /mnt/nas/nexus:/backup
```

Danach `docker compose up -d` ausführen, unter *Zeitplan und Ziel* den Ordner `/backup` eintragen und *Ziel testen*.

- Der Benutzer aus `PUID` muss in dem Ordner schreiben dürfen.
- Nimm für jedes Nexus einen eigenen Ordner. Ältere Backups darin löscht es von selbst.
- Steht in `.env` eine Zeile `COMPOSE_FILE=…`, häng `:docker-compose.override.yml` daran an, sonst beachtet Docker die Datei nicht.
- Ist das NAS nicht eingebunden, meldet Nexus das und schreibt nicht ersatzweise auf die eigene Platte. Ist es wieder da, hilft `docker compose restart homelab`.

**Über WebDAV sichern:** Trag die Adresse des Ordners, Benutzername und Passwort ein. Bei Nextcloud nimmst du am besten ein App-Passwort. Nexus schreibt das Backup zuerst auf die eigene Platte und lädt es dann hoch, dafür muss vorübergehend genug Platz frei sein.

### Backup einspielen

Unter *Einstellungen → Backup* wählst du ein Backup vom Ziel oder eine Datei aus. Nexus prüft es und zeigt dir Stand, Version und Konten. Erst wenn du bestätigst, ersetzt es **alle** Daten und startet neu. Danach melden sich alle mit den Passwörtern von damals wieder an. Den Stand von vorher hebt Nexus 14 Tage auf, so lange kannst du dort zurückwechseln.

- Das Backup darf aus derselben oder einer älteren Version stammen, nicht aus einer neueren.
- Auf der Platte muss Platz für die Backup-Datei und noch einmal für alle Daten frei sein.
- **Umzug auf einen neuen Server:** Nexus dort installieren, ein Admin-Konto anlegen und das Backup einspielen. Es gelten dann wieder die Konten aus dem Backup.

**Von Hand**, falls Nexus nicht mehr startet oder Teile von `data/` einzeln eingebunden sind, im Ordner von Nexus:

```bash
docker compose down
mv data data-alt
mkdir -p data/caddy
cp nexus-backup-<Datum>.nexusbackup data/backup
docker compose run --rm --no-deps homelab sh -c 'node src/unpack.js /data/backup /data/backup.tar && tar -xf /data/backup.tar -C /data && cp -r /data/databases/. /data/ && rm -r /data/databases /data/manifest.json /data/backup /data/backup.tar'
docker compose up -d
```

Das geht ebenso mit einem unverschlüsselten Backup (`.tar.gz`). Bei einem verschlüsselten fragt Nexus nach dem Passwort. Läuft alles, kannst du `data-alt` löschen.

**Nur Datenbanken:** Das kleine Archiv unter *Nur Datenbanken* und die Archive aus Versionen bis 26.12.1 (dort heißen sie `nexus-backup-<Datum>.tar.gz`) enthalten keine Dateien. Sie lassen sich nur von Hand zurückspielen, die Dateien in `data/` bleiben dabei, wie sie sind:

```bash
docker compose down
find data -name "*.db-wal" -delete; find data -name "*.db-shm" -delete
tar -xzf nexus-datenbanken-<Datum>.tar.gz -C data
docker compose up -d
```

## Proxmox-API-Token

1. **Rolle anlegen:** Unter *Datacenter → Permissions → Roles → Create* die Rolle `HomelabDash` mit diesen Rechten anlegen: `Sys.Audit`, `VM.Audit`, `VM.PowerMgmt`, `Datastore.Audit`
2. **Benutzer anlegen:** Unter *Datacenter → Permissions → Users → Add* den Benutzer `homelab` mit Realm *Proxmox VE authentication server* anlegen
3. **Rechte vergeben:** Unter *Datacenter → Permissions → Add → User Permission* Folgendes eintragen: Path `/`, User `homelab@pve`, Role `HomelabDash`, *Propagate* angehakt
4. **Token erstellen:** Unter *Datacenter → Permissions → API Tokens → Add* den User `homelab@pve` wählen und als Token ID `dashboard` eingeben. **Privilege Separation abwählen.**
5. **Eintragen:** Token-ID `homelab@pve!dashboard` und das Secret im Portal unter *Einstellungen → Proxmox* eintragen

**Optionale Rechte** schalten weitere Funktionen frei. Du ergänzt sie in der Rolle `HomelabDash`:

| Recht | Wofür |
|---|---|
| `VM.Console` | Konsole von VMs und Containern im Portal |
| `VM.GuestAgent.Audit` | IP-Adressen von VMs über den qemu-guest-agent (Container brauchen das nicht) |
| `Sys.Modify` | Liste der verfügbaren Proxmox-Updates. Erlaubt dem Token auch Änderungen am Node |
| `VM.Backup` und `Datastore.AllocateSpace` | Nur nötig, wenn Nexus auch Backup-Dateien sehen soll, zu denen es kein Protokoll mehr gibt. Erlaubt dem Token auch, Backups anzulegen. Die Backup-Überwachung läuft ohne diese Rechte |
| `SDN.Audit` | Details zu Bridges unter *Proxmox → Netzwerk*. Pfad `/sdn/zones/localnetwork`, sonst wie oben |

## Netzwerk

Im Modul Netzwerk dokumentierst und überwachst du deine Geräte, Subnetze und VLANs. Dazu gehören:

- **Netzplan:** entsteht automatisch aus Geräten, Serverschrank, Proxmox und Diensten. Eigene Verbindungen ziehst du mit der Maus, der Plan zeigt den Live-Zustand und lässt sich als SVG oder PNG speichern. Er füllt das Fenster von links nach rechts und ordnet sich neu, wenn du es größer oder kleiner ziehst. Auf dem Dashboard gibt es ihn als Modul.
- **IP-Adressen:** Unter *Subnetze & VLANs* zeigt ein Raster jede Adresse eines Subnetzes (bis /22) mit Belegung und Konflikten. Der Geräte-Editor schlägt die nächste freie IP vor.
- **Internet:** Nexus prüft die Verbindung jede Minute, listet Ausfälle mit Ursache (Router oder Leitung), meldet längere Ausfälle und merkt sich deine öffentlichen IP-Adressen. Der Geschwindigkeitstest über Cloudflare (`speed.cloudflare.com`) läuft nur, wenn du ihn startest oder einschaltest.
- **Werkzeuge:** Ping, Traceroute, DNS-Abfrage, Port-Test, Wake-on-LAN und Netzwerkscan.
- **SNMP:** CPU, RAM, Ports und Verlauf von Routern, Switches und Druckern (v1, v2c und v3). Im Serverschrank zeigen Switch-Ports ihren Zustand als LED.

![Netzplan mit Ports, WLAN-Verbindungen und Durchsatz](docs/screenshots/netzplan.webp)

### UniFi

Mit einem UniFi-Controller (Dream Machine, Cloud Gateway, Cloud Key oder selbst betrieben) zeigt der Netzplan, wer an welchem Switch-Port und Access Point hängt, und „Neu im Netz“ übernimmt die Namen der Clients. Nexus liest nur und ändert nichts am Controller.

1. In **UniFi Network** in der linken Seitenleiste *Integrationen* öffnen und einen API-Schlüssel erstellen (UniFi Network 9 oder neuer). Ein Schlüssel aus dem Site Manager (unifi.ui.com) funktioniert nicht.
2. In Nexus unter *Einstellungen → UniFi* einen Namen (z. B. „Zuhause“), die Adresse des Controllers (z. B. `https://192.168.1.1`) und den Schlüssel eintragen.
3. „TLS-Zertifikat prüfen“ bei selbstsigniertem Zertifikat ausgeschaltet lassen, *Verbindung testen* und speichern.

Nimmt der Controller den Schlüssel nur über die neue offizielle Schnittstelle an, sieht Nexus, an welchem Gerät ein Client hängt, aber nicht an welchem Port. Auch den Datenverkehr erfährt es dort nicht.

Es lassen sich mehrere Controller eintragen (*UniFi-Anbindung hinzufügen*), z. B. für das Netz der Eltern oder des Büros. Jeder bekommt einen eigenen Netzplan mit seinem Namen. Weitere Netzpläne ohne UniFi legst du unter *Netzwerk → Netzplan → + Netzplan* an. Ein Gerät landet im Plan, der an ihm eingestellt ist, sonst in dem seines UniFi-Controllers, seines Subnetzes oder dessen, womit es verbunden ist. Unter *Alle* stehen die Pläne nebeneinander und lassen sich mit einer Verbindung der Art „VPN“ verbinden.

### Wake-on-LAN

Nexus schickt das Weckpaket an die Broadcast-Adresse des Subnetzes. Aus einem Docker-Container kommt so ein Paket nur heraus, wenn der Docker-Host Broadcasts weiterleitet:

```bash
sudo sysctl -w net.ipv4.conf.all.bc_forwarding=1 net.ipv4.conf.default.bc_forwarding=1
# zusätzlich für die Bridge des Compose-Netzes (Name mit `ip link` nachsehen):
sudo sysctl -w net.ipv4.conf.br-xxxxxxxxxxxx.bc_forwarding=1
```

Damit das einen Neustart übersteht, die Zeilen als `net.ipv4.conf.all.bc_forwarding = 1` usw. in eine Datei unter `/etc/sysctl.d/` schreiben. Ob das Paket ein anderes VLAN erreicht, entscheidet dein Router.

### Benachrichtigungsgruppen

Unter *Einstellungen → Meldungen → Benachrichtigungsgruppen* fasst du Benutzer und Netzwerkgeräte zusammen. Wer in einer Gruppe ist, bekommt die Meldungen zu ihren Geräten, auch ohne Adminrechte und ohne Zugriff auf das Modul Netzwerk. Sie kommen per E-Mail oder Push, je nachdem, was die Person [eingeschaltet](#meldungen) hat. Ist beides aus, kommen sie per E-Mail. Jede Person kann eine Gruppe bei sich ausschalten. Wer das Modul Netzwerk sehen darf, kann sich außerdem selbst auf bestimmte Gruppen beschränken. Mehrere Geräte auf einmal ordnest du unter *Netzwerk* über die Mehrfachauswahl zu.

Im Betreff stehen Gruppe und Gerät. Darunter beschreibt die E-Mail das Gerät, was dahinter angeschlossen ist und wie viel Datenverkehr in den letzten 24 Stunden darüber lief. Den Datenverkehr kennt Nexus nur bei Geräten, die es per SNMP überwacht oder die an [UniFi](#unifi) hängen. Wie so eine E-Mail aussieht, zeigt der Knopf *Test* in der Gruppe.

## Inventar

Im Inventar stehen Geräte mit Seriennummer, Preis, Garantie und eigenen Feldern, aufgeteilt auf mehrere Boards. Dazu gehören:

- **Anhänge:** Rechnungen, Anleitungen und Fotos bis 40 MB je Datei.
- **Ausgabe:** Du hältst fest, wer ein Gerät hat und bis wann. Das geht mit Nexus-Konten und mit freien Namen. Ist die Rückgabe überfällig, gibt es eine Meldung, auch an die Person selbst, wenn sie ein Konto hat. Frühere Ausgaben bleiben im Verlauf.
- **Etiketten:** Zum Drucken auf A4-Bögen oder mit dem Etikettendrucker. Der QR-Code öffnet den Eintrag in Nexus und führt zu der Adresse, unter der du Nexus beim Drucken geöffnet hast.
- **CSV:** Vorhandene Listen übernimmst du mit *Import*. Nexus ordnet die Spalten zu, zeigt dir vorher, was es übernimmt, und überspringt auf Wunsch, was es schon gibt. Heraus geht es mit *CSV*.

## Filme & Serien (TMDB)

Suche, Poster und Episodenlisten kommen von TMDB, die Bewertungen aus den IMDb-Datensätzen.

1. Kostenloses Konto auf [themoviedb.org](https://www.themoviedb.org) anlegen
2. Unter *Einstellungen → API* einen API-Zugang beantragen (Zweck: privat)
3. Den **API-Lesezugriffs-Token** (beginnt mit `eyJ…`) im Portal unter *Einstellungen → Filme & Serien* eintragen

Die IMDb-Bewertungen (etwa 8 MB) lädt das Portal ohne Schlüssel einmal am Tag. Sie sind nur für private Nutzung freigegeben, siehe [In der Firma](#in-der-firma).

Unter *Einstellungen → Filme & Serien* wählst du deine Streamingdienste aus (Daten von JustWatch über TMDB). Meldungen zu neuen Folgen schaltest du unter *Einstellungen → Meldungen* ein oder aus.

## Home Assistant einbetten

Ergänze in der `configuration.yaml` von Home Assistant diese Zeilen und starte Home Assistant danach neu:

```yaml
http:
  use_x_frame_options: false
```

## Entwicklung

```bash
cd server && npm install && DATA_DIR=../data node src/index.js   # API auf :3000
cd web && npm install && npm run dev                              # Frontend auf :5173 mit Proxy
```

Tests (Node 22, kein Internet nötig): `cd server && npm test`. Jede Testdatei startet einen eigenen Server mit leerem Datenordner auf einem freien Port; deine Daten unter `data/` bleiben unberührt.

## Android-App

Die App in `app/` ist eine Hülle um die Weboberfläche. `app/build.sh` baut sie komplett in Docker nach `app/dist/homelab.apk` und legt beim ersten Mal einen eigenen Signierschlüssel in `app/keystore/` an. Sichere ihn: Updates brauchen denselben Schlüssel. Beim ersten Start fragt die App nach der Adresse deines Portals.

Die App läuft ab Android 8. Ab Android 17 fragt sie vor dem Verbinden nach der Berechtigung für das lokale Netzwerk (*Geräte in der Nähe*). Ohne sie erreicht sie keinen Server in deinem Heimnetz, einen Server im Internet schon.

Die Anmeldung mit dem Firmenkonto und das Drucken von Etiketten gehen in der App nicht, dafür nimmst du den Browser.

Liegt Nexus auf demselben Rechner, kopiert das Skript die App außerdem nach *Dateien → Gemeinsam*. Von dort können alle sie herunterladen und installieren, die Dateien sehen dürfen. Neue Versionen bietet die App danach von selbst an.

## Lizenz

Nexus steht unter der [GNU Affero General Public License v3.0](LICENSE) (nur Version 3). Du darfst es nutzen, ändern und weitergeben. Wer eine geänderte Version weitergibt oder anderen über ein Netzwerk anbietet, muss deren Quellcode unter derselben Lizenz offenlegen. Den Link dazu in der Oberfläche änderst du in `web/src/source.js`, die Quelle für Updates in `server/src/updates.js`.

Copyright (C) 2026 Majesto (Majesto1423)

Dieses Projekt nutzt die TMDB-API, ist aber nicht von TMDB unterstützt oder zertifiziert. Für Daten und Inhalte angebundener Dienste gelten deren eigene Bedingungen.
