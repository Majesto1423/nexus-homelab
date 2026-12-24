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
> - Zugangsdaten zu deinen Diensten liegen unverschlüsselt in den Datenbanken unter `data/`. Schütze den Ordner `data/` und deine Backups entsprechend.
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

Nexus bringt 18 Module mit: Planer, Finanzen, Essen, Wunschliste, Reisen, Tagebuch, Fotos, Filme & Serien, Spiele, Musik, Zeichnen, Proxmox, Dienste, Netzwerk, Serverschrank, Inventar, Dokumente und Dateien. Beim ersten Start wählst du aus, was du brauchst, auf Wunsch mit einem Klick nur Homelab oder nur Alltag:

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

**Vorher sichern:** Halte Nexus mit `docker compose stop` an und kopiere den Ordner `data/`.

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
- **Planer:** Aufgaben lassen sich auf „Nur für mich sichtbar“ stellen. Aufgaben aus Briefen, Reisen und Tagebuch sind immer privat.
- **Eigene Anschlüsse:** AirTrail, Jellyfin, Steam und Spotify verbindet jeder mit seinem eigenen Konto. Für Steam braucht jeder einen eigenen Web-API-Schlüssel. Bei Spotify musst du jede weitere Person in deiner Spotify-App unter *User Management* eintragen.

Beim Update von einer Version vor 1.5.0 wird das vorhandene Konto Admin und behält alle Daten. Vorher legt Nexus eine Kopie der Datenbank als `data/homelab.db.bak-before-accounts` an.

### E-Mail-Adresse und Einladung

Bei jedem Konto lässt sich eine E-Mail-Adresse eintragen, an sie gehen die Meldungen dieser Person. Ihre eigene Adresse kann jede Person auch selbst unter *Einstellungen → E-Mail* ändern.

Neue Konten lädst du per E-Mail ein: Die Person bekommt einen Link und legt darüber ihr Passwort fest. Er gilt 7 Tage und nur einmal. Er führt zu der Adresse, unter der du Nexus beim Einladen geöffnet hast, die Person muss sie also erreichen können. Lässt sich die E-Mail nicht verschicken, zeigt Nexus dir den Link zum Weitergeben. Ohne Mailserver (*Einstellungen → E-Mail*) legst du das Passwort selbst fest.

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

## HTTPS

Nexus selbst spricht nur HTTP. Für HTTPS stellst du einen Reverse-Proxy davor (Zoraxy, Nginx Proxy Manager, Traefik, Caddy …), leitest ihn auf `http://<IP-des-Servers>` weiter und trägst seine Adresse als `TRUSTED_PROXIES` in `.env` ein, zum Beispiel `192.168.1.5/32`. Nur dann sieht Nexus die echten Client-Adressen, die es für die Anmeldesperre braucht. WebSockets müssen erlaubt sein.

## Daten & Backup

Alles liegt im Ordner `data/`:

- `homelab.db`: gemeinsame Datenbank mit Konten, Planer, Dokumenten, Rack, Inventar, Netzwerk, Diensten und Einstellungen
- `users/<Nummer>/`: private Datenbank (`personal.db`) und private Dateien eines Benutzers
- `files/`: Dateien des ersten Benutzers
- `shared/`: der Ordner „Gemeinsam“
- `images/`: Bilder in Dokumenten
- `imdb.db`: IMDb-Bewertungen für *Filme & Serien*. Wird täglich neu geladen und muss nicht gesichert werden
- `media-cache/`: zwischengespeicherte Poster (höchstens etwa 400 MB). Kann gelöscht werden

Für ein Backup reicht es, den Ordner `data/` zu kopieren. Alle Datenbanken zusammen gibt es auch als Archiv unter *Einstellungen → Backup*. So spielst du es zurück, im Ordner von Nexus:

```bash
docker compose down
find data -name "*.db-wal" -delete; find data -name "*.db-shm" -delete
tar -xzf nexus-backup-<Datum>.tar.gz -C data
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

- **Netzplan:** entsteht automatisch aus Geräten, Serverschrank, Proxmox und Diensten. Eigene Verbindungen ziehst du mit der Maus, der Plan zeigt den Live-Zustand und lässt sich als SVG oder PNG speichern. Auf dem Dashboard gibt es ihn als Modul.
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

Unter *Einstellungen → Meldungen → Benachrichtigungsgruppen* fasst du Benutzer und Netzwerkgeräte zusammen. Wer in einer Gruppe ist, bekommt die Meldungen zu ihren Geräten per E-Mail, auch ohne Adminrechte und ohne Zugriff auf das Modul Netzwerk. Admins bekommen weiterhin alle Meldungen. Mehrere Geräte auf einmal ordnest du unter *Netzwerk* über die Mehrfachauswahl zu.

Im Betreff stehen Gruppe und Gerät. Darunter beschreibt die E-Mail das Gerät, was dahinter angeschlossen ist und wie viel Datenverkehr in den letzten 24 Stunden darüber lief. Den Datenverkehr kennt Nexus nur bei Geräten, die es per SNMP überwacht oder die an [UniFi](#unifi) hängen. Wie so eine E-Mail aussieht, zeigt der Knopf *Testmail* in der Gruppe.

## Filme & Serien (TMDB)

Suche, Poster und Episodenlisten kommen von TMDB, die Bewertungen aus den IMDb-Datensätzen.

1. Kostenloses Konto auf [themoviedb.org](https://www.themoviedb.org) anlegen
2. Unter *Einstellungen → API* einen API-Zugang beantragen (Zweck: privat)
3. Den **API-Lesezugriffs-Token** (beginnt mit `eyJ…`) im Portal unter *Einstellungen → Filme & Serien* eintragen

Die IMDb-Bewertungen (etwa 8 MB) lädt das Portal ohne Schlüssel einmal am Tag. Sie sind nur für private Nutzung freigegeben.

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

Liegt Nexus auf demselben Rechner, kopiert das Skript die App außerdem nach *Dateien → Gemeinsam*. Von dort können alle sie herunterladen und installieren, die Dateien sehen dürfen. Neue Versionen bietet die App danach von selbst an.

## Lizenz

Nexus steht unter der [GNU Affero General Public License v3.0](LICENSE) (nur Version 3). Du darfst es nutzen, ändern und weitergeben. Wer eine geänderte Version weitergibt oder anderen über ein Netzwerk anbietet, muss deren Quellcode unter derselben Lizenz offenlegen. Den Link dazu in der Oberfläche änderst du in `web/src/source.js`, die Quelle für Updates in `server/src/updates.js`.

Copyright (C) 2026 Majesto (Majesto1423)

Dieses Projekt nutzt die TMDB-API, ist aber nicht von TMDB unterstützt oder zertifiziert. Für Daten und Inhalte angebundener Dienste gelten deren eigene Bedingungen.
