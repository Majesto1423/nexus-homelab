# Änderungen

Nexus liest diese Datei für den Hinweis „Update verfügbar“. Neue Versionen kommen nach oben, jede Änderung ist ein Punkt.

## 26.12.12 – 30.12.2026

- Planer: Aufgaben kannst du jetzt Personen zuweisen, einer oder mehreren. Zur Auswahl stehen alle Konten, die den Planer nutzen dürfen. Auf dem Board siehst du ihre Kürzel auf der Karte.
- Planer: Wer neu zugewiesen wird, bekommt eine Meldung, und nur die Zugewiesenen werden an die Aufgabe erinnert. Die Meldung schaltet jeder für sich unter Einstellungen → Meldungen ab.
- Planer: Private Aufgaben sehen auch die Zugewiesenen. Sie können sie bearbeiten und abhaken, löschen und weiter zuweisen kannst nur du. Aufgaben aus Briefen, Reisen und Tagebuch bleiben privat und lassen sich nicht zuweisen.
- Planer: Mit Tags ordnest du Aufgaben einem Thema zu. Neue Tags legst du direkt in der Aufgabe an, Namen und Farben änderst du über „Tags“ auf dem Board. Sie gelten für alle, und die Suche findet offene Aufgaben auch über ihren Tag.
- Planer: Das Board filterst du jetzt auch nach Person und nach Tag. Neue Aufgaben übernehmen den gewählten Filter, und „Erledigte löschen“ entfernt nur, was gerade angezeigt wird.
- Die Datenbank bekommt drei neue Tabellen, deine Daten bleiben, wie sie sind. Zurück auf 26.12.11 kommst du auch ohne Backup, dort fehlen Personen und Tags in der Anzeige, und zugewiesene private Aufgaben sieht wieder nur, wer sie angelegt hat.

## 26.12.11 – 30.12.2026

- Planer: Erledigte Aufgaben bleiben auf dem Board jetzt dauerhaft in der Spalte „Erledigt“ stehen, bis du sie selbst löschst. Bisher verschwanden sie dort nach 30 Tagen. Auch ältere sind wieder da, beim Scrollen lädt die Spalte sie nach.
- Planer: „Erledigte löschen“ hat auch abgehakte Unteraufgaben von Aufgaben entfernt, die noch offen sind. Das ist behoben.
- Planer: Vor dem Löschen nennt Nexus jetzt die genaue Zahl. Löschst du eine Liste, steht dort auch, wie viele erledigte Aufgaben mit verschwinden.
- Android-App: Zwei Pakete, die nur beim Bauen gebraucht werden, sind aktualisiert und schließen Sicherheitslücken. Eine neue App brauchst du nicht.
- Die Datenbank bleibt unverändert. Zurück auf 26.12.10 kommst du auch ohne Backup, dort zeigt „Erledigt“ dann wieder nur die letzten 30 Tage.

## 26.12.10 – 30.12.2026

- Planer: „Listen“ ist jetzt ein Board. Jede Liste ist eine Spalte, ganz rechts steht „Erledigt“ mit allem aus den letzten 30 Tagen. Das Board ersetzt die bisherige Listenansicht.
- Planer: Aufgaben ziehst du zwischen den Spalten hin und her und innerhalb einer Spalte an die gewünschte Stelle. Am Handy und Tablet hältst du die Karte dafür kurz gedrückt. Auf „Erledigt“ gezogen ist eine Aufgabe abgehakt, zurückgezogen ist sie wieder offen.
- Planer: Mit „Neue Liste“ legst du eigene Spalten an. Über die drei Punkte einer Spalte änderst du Name und Farbe, schiebst sie nach links oder rechts, archivierst oder löschst sie.
- Planer: Die Karten zeigen Nummer und Fälligkeit, zum Beispiel „in 6 Monaten“, Überfälliges in Rot. Symbole stehen für Notizen, Unteraufgaben, Wiederholung und Erinnerung. Über dem Board filterst du nach „Heute & überfällig“, „Geplant“ und „Ohne Datum“.
- Planer: Aufgaben, die du ohne Liste anlegst, landen in der Spalte ganz links. Verschiebst du die Spalten, ändert sich also auch dieses Ziel.
- Das Ziehen mit dem Finger ist bisher nur mit einem simulierten Android-Handy getestet. Klappt etwas nicht, melde es bitte auf GitHub.
- Die Datenbank bleibt unverändert. Zurück auf 26.12.9 kommst du auch ohne Backup, dort siehst du wieder die alte Listenansicht.

## 26.12.9 – 29.12.2026

- Netzwerk: Der Netzplan füllt jetzt das ganze Fenster von links nach rechts und bis zum unteren Rand. Die Abstände zwischen den Geräten wachsen mit, bei nur wenigen Geräten ist das begrenzt.
- Netzwerk: Ziehst du das Fenster größer oder kleiner oder klappst die Seitenleiste ein, passt sich der Plan neu ein. In breiten Fenstern stehen VMs und Container in mehr Spalten, in schmalen in weniger.
- Netzwerk: Hast du im Netzplan selbst gezoomt oder ihn verschoben, bleibt dein Ausschnitt stehen, bis du auf „Einpassen“ klickst. Geräte, die du von Hand gesetzt hast, behalten ihren Platz im Plan. Danach bleibt auch die Zahl der Spalten gleich, bis du „Neu anordnen“ wählst.
- Netzwerk: Auf dem Handy bleibt der Netzplan lesbar groß, du schiebst ihn mit dem Finger. Das Modul auf dem Dashboard ist unverändert.
- Die Datenbank bleibt unverändert. Zurück auf 26.12.8 kommst du auch ohne Backup, dort steht der Plan dann wieder in der Mitte.

## 26.12.8 – 29.12.2026

- Teams & Slack: Nexus schickt Störungen jetzt in einen Kanal, den das ganze Team liest. Du legst ihn unter Einstellungen → Teams & Slack an, eine Anleitung und ein Test-Knopf sind dabei. Das können nur Admins.
- Teams & Slack: Für jeden Kanal wählst du aus, was dort ankommt, bei Netzwerkgeräten auf Wunsch nur die aus bestimmten Benachrichtigungsgruppen. Was einzelne Benutzer für sich eingestellt haben, bleibt davon unberührt. Persönliches wie Termine und Erinnerungen landet nie in einem Kanal.
- Teams & Slack: Auch andere Programme können Meldungen bekommen, zum Beispiel ein Ticketsystem oder n8n. Nexus schickt sie als JSON an eine Adresse deiner Wahl, der Aufbau steht in der README.
- Teams & Slack: Ist die Gegenstelle nicht erreichbar, versucht Nexus es rund 50 Minuten lang wieder. Schlägt es fehl, steht der Grund in den Einstellungen.
- Teams und Slack sind bisher nur mit nachgebauten Diensten getestet. Klappt etwas nicht, melde es bitte auf GitHub.
- Einstellungen: Hinweise, dass bei einer Benachrichtigungsgruppe Benutzer oder Geräte fehlen, sind jetzt farbig hervorgehoben.
- Die Datenbank bekommt zwei neue Tabellen, deine Daten bleiben, wie sie sind. Zurück auf 26.12.7 kommst du auch ohne Backup, dort schickt Nexus dann nichts mehr in die Kanäle.

## 26.12.7 – 29.12.2026

- Dashboard: Geteilte Dashboards können die anderen jetzt mitbearbeiten, also Module verschieben, vergrößern, hinzufügen und entfernen. Beim Teilen entscheidest du mit „Dürfen auch ändern“, ob sie das dürfen. Änderungen gelten für alle, löschen und für weitere Personen freigeben kannst nur du.
- Dashboard: Was du mit 26.12.5 oder 26.12.6 geteilt hast, können die anderen weiter nur ansehen, bis du den Haken setzt.
- Dashboard: Geteilte Reiter schiebt jeder bei sich an die Stelle, die ihm passt.
- Dashboard: Ändern zwei Leute gleichzeitig dasselbe Dashboard, fragt Nexus beim Speichern nach, statt still zu überschreiben. Das gilt auch, wenn du dein eigenes auf zwei Geräten änderst.
- Teilen: In Safari ging der erste Klick auf „Dürfen auch ändern“ daneben, auch bei Reisen und Einkaufslisten. Das ist behoben.
- Die Datenbank bekommt ein neues Feld, deine Daten bleiben, wie sie sind. Zurück auf 26.12.6 kommst du auch ohne Backup, dort können die anderen geteilte Dashboards wieder nur ansehen.

## 26.12.6 – 29.12.2026

- Texteditor: In Dokumenten und im Tagebuch verschwindet kein Text mehr, wenn in einer Zeile zwei Backticks (`) stehen und du weitertippst.
- Texteditor: Ein Link endet jetzt am Leerzeichen und nimmt den folgenden Text nicht mehr mit.
- Texteditor: Wechselst du die Art einer Liste, gilt das für die ganze Liste statt nur für einen Punkt. Die Rücktaste rückt leere Listenpunkte und leere Zeilen in Zitaten aus.
- Texteditor: Dahinter steht jetzt Tiptap 3. Deine Texte bleiben, wie sie sind.
- Dateien: AVIF- und HEIC-Bilder und Opus-Musik liefert Nexus jetzt mit dem richtigen Dateityp aus.
- Server: Er läuft jetzt mit Express 5. An der Bedienung ändert sich dadurch nichts.
- Die Datenbank bleibt unverändert. Zurück auf 26.12.5 kommst du auch ohne Backup.

## 26.12.5 – 29.12.2026

- Dashboard: Ein einzelnes Dashboard kannst du jetzt für andere Benutzer freigeben. Der Knopf „Teilen“ steht neben „Anpassen“, sobald es mehr als ein Konto gibt. Bei den anderen erscheint es als weiterer Reiter, und sie bekommen eine Meldung.
- Dashboard: Geteilt wird nur, welche Module wo liegen. Jeder sieht darauf die Module, die sein Konto öffnen darf, und bei privaten Modulen wie Finanzen oder Essen seine eigenen Daten. Ändern kannst es nur du, die anderen können sich eine Kopie anlegen.
- Musik: Die Suche stürzt nicht mehr ab, wenn du bei angezeigten Treffern den Filter wechselst, zum Beispiel von Künstlern zu Songs.
- Verbindungen: Zu Proxmox, UniFi, Home Assistant, Immich, Jellyfin und den überwachten Diensten spricht Nexus bei HTTPS jetzt HTTP/2, wenn die Gegenstelle es anbietet. Dahinter steht das Paket undici 8.
- Oberfläche: Sie läuft jetzt mit React 19. Am Aussehen und an der Bedienung ändert sich dadurch nichts.
- Die Datenbank bekommt eine neue Tabelle, deine Daten bleiben, wie sie sind. Zurück auf 26.12.4 kommst du auch ohne Backup, geteilte Dashboards sehen die anderen dort nicht mehr.

## 26.12.4 – 28.12.2026

- E-Mails: Unter Einstellungen → Name & Firma lädst du jetzt ein Bild hoch, das als Signatur unter jeder E-Mail von Nexus steht, auch unter Einladungen. Die Breite stellst du mit einem Regler ein, eine Vorschau zeigt das Ergebnis.
- E-Mails: Das Bild kann eine PNG-, JPG-, WebP- oder SVG-Datei sein. Nexus macht daraus PNG oder JPG, weil Outlook die anderen Formate nicht anzeigt. Durchsichtige Stellen werden weiß, damit dunkle Schrift auch in dunklen Mailprogrammen lesbar bleibt.
- E-Mails: Ohne Bild bleiben sie reiner Text wie bisher.
- Die Signatur ist bisher nur mit einem nachgebauten Mailserver getestet. Sieht sie in deinem Mailprogramm falsch aus, melde es bitte auf GitHub.
- Die Datenbank bleibt unverändert. Zurück auf 26.12.3 kommst du auch ohne Backup, E-Mails gehen dort wieder ohne Bild hinaus.

## 26.12.3 – 28.12.2026

- Meldungen: Jeder Benutzer stellt jetzt unter Einstellungen → Meldungen für sich ein, was ihm gemeldet wird, zum Beispiel nur Ausfälle von Netzwerkgeräten oder nur Anmeldungen. Zur Auswahl steht, was sein Konto sehen darf. Bisher galten die Schalter für alle, und Meldungen aus dem Homelab gingen nur an Admins.
- Meldungen: Zu Netzwerkgeräten kommen sie für alle Geräte oder nur für bestimmte Benachrichtigungsgruppen. Wer in einer Gruppe ist, kann sie bei sich ausschalten.
- Meldungen: Erinnerungen an Termine, Erinnerungen an Aufgaben, Termine mit anderen, die Zusammenfassung am Morgen und die Müllabfuhr lassen sich einzeln ausschalten.
- Meldungen: Eigene Schalter haben jetzt auch Zertifikate, volle Speicher, Garantien, überfällige Rückgaben, Ausgeliehenes, Geteiltes, Wunschpreise und das Backup von Nexus.
- Meldungen: Nach dem Update ist bei Admins alles eingestellt wie vorher. Alle anderen bekommen wie bisher die Meldungen ihrer Benachrichtigungsgruppen und schalten den Rest selbst ein.
- Meldungen: In Benachrichtigungsgruppen zählt jetzt, was jemand eingeschaltet hat. Wer nur Push an hat, bekommt keine E-Mail mehr dazu. Sind E-Mail und Push aus, kommt weiter eine E-Mail.
- Dashboard: Die Liste der Meldungen und „Leeren“ gelten nur noch für das eigene Konto. Wer das Netzwerk sehen darf, sieht dort auch Meldungen zum Internet, und jeder sieht neue Anmeldungen an seinem Konto.
- Sicherheit: Nexus nimmt nicht mehr beliebig viele Anfragen in kurzer Zeit an, damit niemand den Server lahmlegt. Die Grenze liegt weit über dem, was eine Seite braucht. Läuft Nexus hinter einem eigenen Reverse-Proxy, muss dessen Adresse als TRUSTED_PROXIES in der .env stehen, sonst zählen alle Geräte zusammen.
- Sicherheit: Wer das Firmenkonto nutzt, sollte aktualisieren. Bisher ließ sich der Anmeldedienst über Nexus ohne Anmeldung beliebig oft befragen.
- Die Datenbank bekommt zwei neue Felder, deine Daten bleiben, wie sie sind. Zurück auf 26.12.2 kommst du auch ohne Backup. Dort gelten dann wieder die Schalter von vorher für alle.

## 26.12.2 – 25.12.2026

- Planer: Termine kannst du auf „Nur für mich sichtbar“ stellen und anderen Benutzern zuweisen. Wer zugewiesen ist, bekommt eine Meldung, sieht den Termin auch dann, wenn er privat ist, und wird daran erinnert.
- Planer: Nexus zeigt jetzt auch Kalender aus Google, Apple, Outlook oder Nextcloud an. Du trägst sie unter Einstellungen → Planer & Kalender ein, sehen kannst nur du sie. Geändert wird dort nichts.
- Backup: Ein Backup enthält jetzt alles, also auch Dateien, Briefe, Bilder und Zeichnungen. Bisher waren es nur die Datenbanken. Nexus sichert auf Knopfdruck oder nach Zeitplan, verschlüsselt und auf Wunsch auf ein NAS oder per WebDAV. Den Zeitplan schaltest du unter Einstellungen → Backup ein.
- Backup: Zurückspielen geht im Browser. Den Stand davor hebt Nexus 14 Tage auf, so lange kannst du zurückwechseln.
- Papierkorb: Gelöschte Dokumente, Dateien, Briefe und Zeichnungen lassen sich 30 Tage lang zurückholen. Von Dokumenten und ersetzten Dateien gibt es außerdem frühere Fassungen.
- Dateien: Lädst du eine Datei hoch, die es dort schon gibt, fragt Nexus, ob es sie ersetzen oder beide behalten soll. Große Uploads brechen nicht mehr nach fünf Minuten ab.
- Reisen und Einkaufslisten: Einzelne Reisen und Listen kannst du mit anderen Konten teilen, zum Ansehen oder auch zum Ändern. Ohne Freigabe sieht sie weiter nur, wer sie angelegt hat.
- Benutzer: Gruppen geben mehreren Konten dieselben Rechte. Die Zwei-Faktor-Anmeldung machst du auf Wunsch zur Pflicht, für Admins oder für alle.
- Benutzer: Die Anmeldung geht auch mit einem Firmenkonto, zum Beispiel über Microsoft Entra ID, Google Workspace, Keycloak oder Authentik. Die Android-App braucht weiter ein Passwort.
- Protokoll: Unter Einstellungen → Protokoll sehen Admins, wer was geändert hat, zum Beispiel wer ein Dokument gelöscht oder eine VM gestoppt hat. Private Daten stehen dort nicht.
- Inventar: Rechnungen, Anleitungen und Fotos hängst du direkt an den Eintrag. Etiketten mit QR-Code druckst du auf A4-Bögen oder mit dem Etikettendrucker.
- Inventar: Du hältst fest, wer ein Gerät hat und bis wann. Ist die Rückgabe überfällig, kommt eine Meldung. Vorhandene Listen übernimmst du aus einer CSV-Datei.
- In der Firma: Die Modulauswahl „Unternehmen“ schaltet aus, was im Betrieb selten gebraucht wird. Unter Einstellungen → Name & Firma bekommt Nexus einen eigenen Namen und ein eigenes Logo. Wetter, Filme und Spiele nutzen Quellen, die nur privat kostenlos sind. Was im Betrieb gilt, steht in der README.
- Firmenkonto und WebDAV sind neu und bisher nur mit nachgebauten Diensten getestet. Klappt es mit deinem nicht, melde es bitte auf GitHub.
- Die Datenbank bekommt neue Tabellen und Felder, deine Daten bleiben, wie sie sind. Zurück auf 26.12.1 kommst du auch ohne Backup. Private Termine und Dokumente im Papierkorb sehen dort aber wieder alle Konten, die Planer oder Dokumente öffnen dürfen.

## 26.12.1 – 24.12.2026

- Versionsnummern: Ab jetzt stehen sie für Jahr, Monat und laufendes Update. 26.12.1 ist das erste nach diesem Schema im Dezember 2026, im Januar geht es mit 27.1.1 los. Am Aktualisieren ändert sich nichts.
- Sicherheit: Das Paket ws hinter der VM-Konsole schließt zwei Lücken, über die sich ein Server lahmlegen lässt. In Nexus kam nur heran, wer angemeldet ist und Proxmox bearbeiten darf.
- Sicherheit: Im Protokoll des Containers stehen keine Steuerzeichen mehr. Ein präparierter Benutzername bei einer fehlgeschlagenen Anmeldung konnte vorher die Anzeige im Terminal verändern.
- E-Mails: Das Paket für den Versand (nodemailer) ist auf dem Stand 10.6.10.
- Quellcode: Die Kommentare sind gekürzt und durchgehend englisch, auch in .env.example. Das betrifft rund 230 Dateien. Wer den Code selbst angepasst hat, muss beim Zusammenführen mit Konflikten rechnen.
- Die Datenbank bleibt unverändert, der Weg zurück auf 1.10.0 ist also möglich.

## 1.10.0 – 23.12.2026

- Benutzer: Bei jedem Konto lässt sich jetzt eine E-Mail-Adresse eintragen, an sie gehen die Meldungen dieser Person. Ihre eigene Adresse kann jede Person auch selbst unter Einstellungen → E-Mail ändern.
- Benutzer: Neue Konten lädst du per E-Mail ein. Die Person bekommt einen Link und legt darüber ihr Passwort fest. Er gilt 7 Tage und nur einmal. Lässt sich die E-Mail nicht verschicken, zeigt Nexus dir den Link zum Weitergeben.
- Meldungen: Unter Einstellungen → Meldungen gibt es jetzt Benachrichtigungsgruppen aus Benutzern und Netzwerkgeräten. Wer in einer Gruppe ist, bekommt die Meldungen zu ihren Geräten per E-Mail, auch ohne Adminrechte und ohne Zugriff auf das Modul Netzwerk.
- Meldungen: Ist ein Gerät nicht erreichbar, weil eines davor ausgefallen ist, erfährt das auch seine Gruppe. Sie bekommt eine Meldung für alle ihre betroffenen Geräte zusammen.
- Meldungen: E-Mails zu Netzwerkgeräten nennen im Betreff die Gruppe und das Gerät. Darunter stehen Typ, Modell, Adresse und Standort, was hinter dem Gerät angeschlossen ist und wie viel Datenverkehr in den letzten 24 Stunden darüber lief. Ein Beispiel verschickt der Knopf „Testmail“ in der Gruppe.
- Meldungen: Admins bekommen weiterhin alle Meldungen über ihre eingeschalteten Kanäle. Auch ihre E-Mails zu Netzwerkgeräten sind jetzt so ausführlich.
- Meldungen: Den Datenverkehr kennt Nexus bei Geräten, die es per SNMP überwacht oder die an UniFi hängen. Bei UniFi beginnt die Messung mit diesem Update. Nimmt dein Controller den Schlüssel nur über die neue offizielle Schnittstelle an, gibt es dort keine Werte.
- Netzwerk: Geräte ordnest du einer Gruppe beim Bearbeiten zu, mehrere auf einmal über die Mehrfachauswahl. Die Geräteliste lässt sich nach Gruppe filtern.

## 1.9.5 – 23.12.2026

- Zeichnen: Farben wählst du jetzt aus einem Farbkreis. Rundherum liegt der Farbton, zur Mitte hin wird die Farbe blasser, ein Regler darunter macht sie dunkler. Einen Farbcode kannst du auch eintippen.
- Zeichnen: Der Farbkreis steht rechts bei Pinsel und Füllen. Am Handy öffnest du ihn über den runden Farbknopf in der Werkzeugleiste, ein Tipp daneben schließt ihn wieder.
- Zeichnen: Bei Malebenen stehen die Ebenen in der rechten Spalte jetzt über „Um den Arm wickeln“ und sind so schneller erreichbar.

## 1.9.4 – 23.12.2026

- Dashboard: Module lassen sich jetzt überall auch schmaler ziehen. Bisher sprang ein Modul, das allein in seiner Reihe stand, sofort auf volle Breite zurück, und neben einem höheren Modul passierte gar nichts.
- Dashboard: Die Kante bleibt, wo du sie loslässt. Steht rechts ein Modul, passt es sich an, sonst bleibt der Platz frei, auch nach dem Speichern. In den freien Platz passt ein weiteres Modul. Solange du nichts schmaler ziehst, füllen die Reihen weiter die ganze Breite, bestehende Dashboards sehen aus wie vorher.
- Dashboard: Ein Modul am Ende einer Reihe gibt seinen Platz nicht mehr an das linke ab. Um Breite zwischen zwei Modulen zu verteilen, ziehst du an der Lücke dazwischen.
- Dashboard: Beim Kleinerziehen am unteren Fensterrand wird ein Modul nicht mehr von selbst höher, und das letzte Modul der Seite fällt nicht mehr auf die kleinste Höhe zusammen.

## 1.9.3 – 23.12.2026

- Diese Version behebt rund 130 Fehler, darunter einige Sicherheitslücken. Neue Bereiche gibt es nicht, die Datenbank bleibt unverändert.
- Sicherheit: Die Anmeldesperre ließ sich mit vielen gleichzeitigen Versuchen umgehen. Außerdem konnte jedes Gerät im Netz ohne Anmeldung den Arbeitsspeicher füllen, bis Nexus abstürzte. Beides geht nicht mehr.
- Sicherheit: Hinter einem eigenen Reverse-Proxy hielt Nexus alle Geräte für eines, fünf falsche Passwörter sperrten deshalb alle aus. Jetzt gilt TRUSTED_PROXIES aus der .env auch hier. Steht dort schon die Adresse deines Proxys, musst du nichts tun.
- Sicherheit: Abmelden, ein neues Passwort und das Beenden von Sitzungen schließen jetzt auch offene VM-Konsolen.
- Sicherheit: Konten ohne Adminrechte senden Testmails nur noch an ihre eigene Adresse. Eine am Gerät gespeicherte SNMP-Community geht nur noch an dessen Adresse. Fehlermeldungen nennen keine internen Pfade mehr.
- Sicherheit: Über HTTPS merken sich Browser jetzt ein halbes Jahr lang, dass Nexus nur verschlüsselt erreichbar ist (HSTS). Das Zertifikat deines Proxys sollte also nicht ablaufen.
- Speichern: Bricht die Verbindung ab, versucht Nexus bei Dokumenten, Briefen, Tagebuch, Aufgaben und Notizen so lange weiter, bis alles gespeichert ist. Text landet auch nicht mehr im falschen Dokument.
- Speichern: Hat ein anderes Gerät ein Dokument, einen Tagebucheintrag oder die Dashboard-Notiz inzwischen geändert, fragt Nexus, welche Fassung bleiben soll.
- Speichern: Läuft die Anmeldung beim Schreiben ab, erscheint sie über der offenen Seite. Danach geht es an derselben Stelle weiter.
- Fehlermeldungen: Scheitert das Laden oder Speichern, steht der Grund da, beim Laden mit „Erneut versuchen“. Vorher sahen Listen und Dashboard-Module dann einfach leer aus, und wer weitertippte, konnte seine Notizen, Lesezeichen oder Dashboards überschreiben.
- Eingaben: Halb ausgefüllte Fenster fragen vor dem Schließen nach, und ein Doppelklick legt nichts mehr doppelt an.
- Beträge: „1.299“ wurde an vielen Stellen als 1,30 Euro gespeichert. Punkt und Komma werden jetzt überall richtig gelesen.
- Dateien: Gescheiterte Uploads zählen nicht mehr als hochgeladen und lassen sich wiederholen. Gleichnamige Dateien in einem Upload überschreiben sich nicht mehr.
- Reisen: Ausgaben in den Finanzen folgen jetzt jeder Änderung an Buchungen, Programmpunkten und Packliste. Beim Löschen fragt Nexus, ob sie bleiben sollen.
- Einkaufsliste: Haken, die du ohne Empfang setzt, bleiben gemerkt und werden nachgesendet. Die Liste muss dafür vorher geöffnet gewesen sein.
- Planer: Die Schnelleingabe versteht Datum und Uhrzeit zuverlässiger. Unmögliche Tage wie der 31.02. nimmt Nexus nirgends mehr an.
- Suche (Strg+K): Sie findet jetzt auch Zeichnungen, Mahlzeiten und Ausgaben.
- Netzwerk: UniFi funktioniert auch mit API-Schlüsseln, die nur für die offizielle API gelten. Vorher brach die Abfrage ab.
- Bilder: Große Fotos verkleinert der Browser vor dem Hochladen, der Aufnahmeort fällt dabei weg.
- Handy: Seiten lassen sich nicht mehr seitlich verschieben, und Knöpfe liegen nicht mehr unter der Adressleiste des Browsers oder dem Mini-Player. „Zurück“ schließt offene Fenster, statt die Seite zu verlassen.
- Safari auf iPhone, iPad und Mac: Kabel im Rack, Packliste, Bewertungen und weitere Stellen sitzen jetzt richtig.
- Darstellung: Schrift ist in allen Designs besser lesbar. Abgeschnittene Texte bei großer Schrift, langen Wörtern und mittleren Fensterbreiten sind behoben.
- Bedienung: Karten, Tabellenzeilen und Fenster gehen auch mit der Tastatur, Felder haben Namen für Vorleseprogramme.
- README: Ein neuer Abschnitt beschreibt, wie du ohne Passwort oder Handy wieder in das einzige Admin-Konto kommst.

## 1.9.2 – 22.12.2026

- Aktualisieren: Ein Befehl statt drei. „./update.sh“ im Ordner von Nexus holt die neue Version, startet sie, wartet, bis sie bereit ist, und räumt alte Images von Nexus weg. Schlägt ein Schritt fehl, hört das Skript dort auf. Wer Nexus selbst baut, nutzt denselben Befehl.
- Aktualisieren: Beim Update auf diese Version ist das Skript noch nicht da. Einmal „git pull && ./update.sh“ holt es und führt es gleich aus, die drei bisherigen Befehle gehen auch weiterhin.
- Einstellungen → Updates zeigt bei der nächsten Version diesen einen Befehl.

## 1.9.1 – 22.12.2026

- Netzwerk: Neue Überwachungsart „Status aus UniFi“. Nexus fragt dann nicht das Gerät selbst, sondern den UniFi-Controller, ob es verbunden ist: UniFi-Geräte nach ihrem Status, alle anderen nach der Liste der verbundenen Clients. Gedacht für Geräte hinter einer Firewall, die Ping und SNMP sperrt. Das Gerät braucht dafür eine MAC-Adresse; Antwortzeit und Messwerte gibt es so nicht.
- Netzwerk: Wählbar im Geräte-Formular, in der Mehrfachauswahl und bei „Aus UniFi“. Dort gibt es die Wahl „Für alle der Status aus UniFi“, und die Automatik nimmt UniFi, wenn ein Gerät weder auf SNMP noch auf Ping antwortet.
- Netzwerk: Die Geräteseite zeigt bei dieser Überwachung, worüber UniFi das Gerät sieht (Switch und Port oder Access Point, WLAN, Signal), dazu Modell und Firmware. Ist der Controller gerade nicht erreichbar, bleibt der letzte Status stehen und ein Hinweis sagt, von wann er ist; nur der Controller selbst gilt dann als ausgefallen.

## 1.9.0 – 21.12.2026

- Dashboard: Mehrere Unter-Dashboards als Reiter, z. B. Übersicht, Alltag, Medien und Homelab. Reiter lassen sich im Bearbeiten-Modus anlegen, umbenennen, verschieben und löschen; jeder hat eigene Module.
- Dashboard: Die Module liegen auf einem Raster mit 24 Spalten. Unter „Anpassen“ zieht man sie an eine andere Stelle und an der Ecke oder den Kanten auf jede Größe. Mit der Tastatur geht es auch: Pfeiltasten verschieben, Umschalt und Pfeiltasten ändern die Größe.
- Dashboard: Jede Reihe geht über die ganze Breite. Wird ein Modul breiter oder schmaler, passen sich die Nachbarn an. Das Dashboard nutzt die ganze Bildschirmbreite, auch auf breiten Monitoren.
- Dashboard: Neue Kennzahl-Module für Dienste, VMs und Container, CPU-Last, Arbeitsspeicher, Speicherbelegung und Netzwerkgeräte. Je nach Größe zeigen sie eine Messuhr, eine Zahl mit Verlauf der letzten Stunde oder ein Feld je Dienst, Gast oder Gerät.
- Dashboard: Meldungen erscheinen als Ereignisliste mit Uhrzeit. Das Wetter zeigt in flachen Kacheln die Vorhersage neben dem aktuellen Wetter. Am Handy stehen die Module untereinander, Kennzahlen zu zweit nebeneinander.
- Bestehende Dashboards: Eigene Gruppen werden zu Unter-Dashboards, dazu kommt vorne eine neue Übersicht. Gespeichert wird im neuen Format erst, wenn man das Dashboard anpasst und speichert.

## 1.8.3 – 21.12.2026

- Netzwerk: Unter Einstellungen → UniFi lassen sich mehrere Controller eintragen, jeder mit eigenem Namen, z. B. für Zuhause und das Netz der Eltern. Jeder Controller bekommt einen eigenen Netzplan mit seinem Namen.
- Netzwerk: Netzpläne lassen sich auch ohne UniFi anlegen, umbenennen und löschen (Reiter über dem Netzplan, „+ Netzplan“). Einer ist das Hauptnetz, in dem Nexus läuft; nur dort zeigt das Internet die Prüfung von Nexus.
- Netzwerk: Die Ansicht „Alle“ zeigt alle Netzpläne nebeneinander, jeden mit eigenem Internet. Mit der neuen Verbindungsart „VPN“ lassen sich die Pläne verbinden. Im einzelnen Plan erscheint die Gegenstelle gestrichelt mit dem Namen des anderen Plans.
- Netzwerk: Ein Gerät landet im Plan, der an ihm eingestellt ist (Feld „Netzplan“, auch in der Mehrfachauswahl), sonst in dem seines UniFi-Controllers, seines Subnetzes (Feld „Netzplan“ am Subnetz) oder dessen, womit es verbunden ist. Was nirgends hingehört, kommt ins Hauptnetz.
- Bestehende Installationen: Der bisherige Netzplan heißt „Zuhause“ und behält die UniFi-Anbindung, verschobene Plätze und gezogene Verbindungen.

## 1.8.2 – 21.12.2026

- Bewegung: Dialoge und die Suche (Strg+K) blenden ein und wieder aus, Meldungen gleiten herein, Fehlermeldungen wackeln kurz. Beim Wechsel des Moduls blendet die Seite ein, aufklappbare Bereiche wachsen auf und zu.
- Bewegung: Die Markierung des gewählten Reiters gleitet zum neuen Reiter. Kennzahlen zählen zu ihrem Wert hoch, Diagramme und Balken zeichnen sich beim ersten Anzeigen ein.
- Bewegung: Ein ausgefallenes Gerät pulsiert kurz, im Netzplan laufen auf funktionierenden Verbindungen langsam grüne Punkte. Beim Laden zeigen graue Platzhalter, was gleich kommt.
- Bewegung: Beim Abhaken zeichnet sich der Haken, der Strich läuft über den Text und Erledigtes rutscht nach unten (Planer, Einkaufsliste, Packliste, Heute). In Listen blenden neue Einträge ein, gelöschte aus, der Rest rückt nach.
- Alles folgt der Einstellung „Bewegung“ unter Einstellungen → Design und der Systemeinstellung „Bewegung reduzieren“.

## 1.8.1 – 21.12.2026

- Dashboard: Jedes Modul lässt sich über den Knopf oben rechts vergrößern. Es wächst mit einer Animation aus seiner Zelle über das Dashboard und kehrt beim Schließen (Klick daneben, Esc oder derselbe Knopf) wieder dorthin zurück. Vergrößert zeigen Listen alle Einträge statt „+ n weitere“.
- Dashboard: Der vergrößerte Netzplan lässt sich verschieben und zoomen, auch mit zwei Fingern. Ein Klick auf ein Gerät zeigt seine Details. Auf kleinen Bildschirmen beginnt er lesbar beim Internet-Anschluss, „Einpassen“ zeigt den ganzen Plan.

## 1.8.0 – 21.12.2026

- Netzwerk: Fällt ein Gerät aus, meldet sich nur noch das erste ausgefallene Gerät im Netzplan, zum Beispiel der Switch, und nicht jedes Gerät dahinter einzeln. Die Meldung nennt die betroffenen Geräte, deren Geräteseite zeigt „Liegt hinter …“. Ohne Verbindungen im Netzplan meldet jedes Gerät wie bisher.
- Netzwerk: In der Geräteliste lassen sich mehrere Geräte auswählen, auch ganze Subnetze oder per Umschalt-Klick ein Bereich. Für die Auswahl kannst du gemeinsam prüfen, Überwachung und SNMP-Zugang, Meldungen, Typ und Standort ändern oder sie löschen.
- Netzwerk: Mit „Aus UniFi“ übernimmst du Geräte und auf Wunsch Clients aus UniFi. Bei einer schon erfassten MAC-Adresse fragt Nexus, ob es das Gerät überspringen, aktualisieren oder zusätzlich anlegen soll. Für jedes Gerät probiert Nexus die SNMP-Zugänge durch und überwacht es sonst per Ping.
- Netzwerk: Neue Sortierung „Topologie“ zeigt die Geräte als Baum wie in UniFi, vom Internet über Router und Switches bis zu den Endgeräten. Zweige lassen sich zuklappen, Geräte ohne Verbindung im Netzplan stehen in einer eigenen Gruppe.
- Proxmox-Konsole: Umstellung auf noVNC 1.7.
- Anmeldung: Neue Passwörter werden mit bcryptjs 3 gespeichert, bestehende Passwörter gelten weiter.
- Das Image installiert better-sqlite3 13 als fertiges Modul, statt es beim Bauen zu kompilieren.
- Android-App 1.13.0: Capacitor 9, läuft ab Android 8 und fragt ab Android 17 nach der Berechtigung für das lokale Netzwerk. Neu bauen musst du sie nur, wenn du die App selbst baust (README, Abschnitt Android-App).
- Kleinere Updates von Abhängigkeiten (net-snmp, nodemailer, Schriften).

## 1.7.1 – 19.12.2026

- Sicherheit: Einige Prüfungen von Eingaben brauchten bei sehr langen, absichtlich so gebauten Werten quadratisch viel Zeit. Ein angemeldetes Konto konnte Nexus damit für Minuten blockieren, zum Beispiel über eine Server-Adresse in den Einstellungen oder einen Rezept-Text. Alle diese Stellen arbeiten jetzt in einem Durchgang.
- Vorschauen und Wortzählungen von Dokumenten, Tagebuch, Reisen und Rezepten zeigen maskierte HTML-Sonderzeichen jetzt richtig an, statt sie doppelt umzuwandeln. Kaputte Sonderzeichen auf den Seiten des Auswärtigen Amts lassen die Reisetipps nicht mehr scheitern.
- Planer: Ein doppelt angegebenes Datum in der Anfrage führt nicht mehr zu einem Serverfehler.
- Briefe: Ein hochgeladenes PDF liegt während der Prüfung in einem eigenen, nur für Nexus lesbaren Ordner.
- Einträge im Container-Protokoll bleiben immer eine Zeile, auch wenn ein Benutzername Zeilenumbrüche enthält.
- Die Basis-Images sind jetzt fest per Prüfsumme angegeben, Dependabot hält sie aktuell.

## 1.7.0 – 19.12.2026

- Nexus kommt jetzt als fertiges Image von GitHub (ghcr.io/majesto1423/nexus-homelab) für x86-64 und ARM64, auch für den Raspberry Pi 4 und 5 mit 64-Bit-System. Installieren und Aktualisieren dauern damit Sekunden statt Minuten.
- Aktualisieren geht ab jetzt mit „git pull“, „docker compose pull“ und „docker compose up -d“. Beim ersten Update wechselt Nexus von selbst vom selbst gebauten zum fertigen Image, deine Daten bleiben erhalten.
- Wichtig, wenn du den Code von Nexus selbst geändert hast: Stell vor dem Update auf „Selbst bauen“ um (README), sonst läuft danach das offizielle Image ohne deine Änderungen.
- Mit NEXUS_VERSION in .env bleibt Nexus auf einer festen Version.
- Nexus fährt sauber herunter: Laufende Anfragen dürfen noch bis zu 10 Sekunden fertig werden, danach werden die Datenbanken geschlossen. Bisher wurde Nexus beim Stoppen nach 10 Sekunden hart beendet.
- Neue Adresse /api/health für Überwachungswerkzeuge wie Uptime Kuma. Sie braucht keine Anmeldung und meldet, ob die Datenbank beschreibbar ist und genug Platz frei ist.
- Die Protokolle der Container belegen höchstens 30 MB je Container.
- Neue Versionen werden erst gemeldet, wenn ihr Image fertig ist.

## 1.6.0 – 18.12.2026

- Netzwerk: Neuer Netzplan. Er entsteht automatisch aus Geräten, Serverschrank, Proxmox und Diensten. Eigene Verbindungen ziehst du mit der Maus, Positionen bleiben gespeichert, der Plan zeigt den Live-Zustand und lässt sich als SVG oder PNG speichern.
- Netzwerk: Unter „Subnetze & VLANs“ zeigt ein Raster jede Adresse eines Subnetzes mit Belegung und Konflikten. Der Geräte-Editor schlägt die nächste freie IP vor und warnt bei doppelten Adressen.
- Netzwerk: Neues Register „Internet“. Nexus prüft die Verbindung jede Minute, listet Ausfälle mit Ursache, meldet längere Ausfälle und merkt sich die öffentlichen IP-Adressen. Ein Geschwindigkeitstest über Cloudflare läuft nur, wenn du ihn startest oder einschaltest.
- Netzwerk: Neues Register „Werkzeuge“ mit Ping, Traceroute, DNS-Abfrage, Port-Test, Wake-on-LAN und dem Netzwerkscan.
- Netzwerk: UniFi-Anschluss per API-Schlüssel (Einstellungen → UniFi, Schlüssel aus „Integrationen“ in UniFi Network). Der Netzplan zeigt dann, wer an welchem Switch-Port und Access Point hängt, und „Neu im Netz“ übernimmt die Namen der Clients.
- Serverschrank: Ports von Switches mit SNMP zeigen ihren Zustand als LED.
- Dashboard: Neues Modul „Netzplan“.

## 1.5.2 – 18.12.2026

- Sicherheit: Eine unerwartete Nachricht von Home Assistant kann Nexus nicht mehr zum Absturz bringen.
- Sicherheit: Bei der Zwei-Faktor-Anmeldung gilt die Grenze von fünf falschen Codes jetzt in jedem Fall, und eine begonnene Anmeldung lässt sich nicht ein zweites Mal verwenden.
- Sicherheit: Über Texte in Aufgaben und Terminen lassen sich keine fremden Einträge mehr in den abonnierten Kalender (ICS-Link) schmuggeln.
- Sicherheit: Die Spotify-Rückleitung verbindet nur noch eine Anmeldung, die in deinem Nexus gestartet wurde. Ein fremder Link kann Nexus nicht mehr mit einem anderen Spotify-Konto verbinden.
- Ungewöhnliche Werte in Anfragen führen nicht mehr zu Serverfehlern oder unsinnigen Einträgen, etwa bei Mahlzeiten im Tagebuch oder bei Zeiträumen in Statistiken.
- Interne Zwischenspeicher wachsen nicht mehr unbegrenzt, und zwei gleichzeitig hochgeladene Brief-PDFs kommen sich nicht mehr in die Quere.
- Aktualisierte Abhängigkeiten ohne Änderung an der Bedienung, darunter ws, vite und dompurify.

## 1.5.1 – 17.12.2026

- Sicherheit: Rezept-Import und Bilder per Link rufen keine Adressen im Heimnetz mehr ab, auch nicht über Weiterleitungen. Bilder von eigenen Geräten lädst du stattdessen als Datei hoch.
- Sicherheit: Eine präparierte Seite im Rezept-Import kann Nexus nicht mehr für alle blockieren.
- Sicherheit: Einen ntfy-Server im Heimnetz können Benutzer ohne Admin-Rechte nur eintragen, wenn ihn auch ein Admin benutzt.
- App 1.12.0: Die Android-App findet Updates auch im Ordner „Gemeinsam“ und damit für alle Benutzer. Dafür muss sie einmal neu gebaut werden.

## 1.5.0 – 17.12.2026

- Mehrere Benutzer: Unter Einstellungen → Benutzer legst du Konten an und stellst für jedes pro Modul ein, ob jemand es gar nicht sieht, nur ansehen oder auch bearbeiten darf.
- Tagebuch, Finanzen, Essen, Reisen, Wunschliste, Briefe, Zeichnungen, Musik, Spiele, Filme & Serien, Dashboard und Design sind für jeden getrennt. Planer, Dokumentation und alles rund ums Homelab sind für alle gleich.
- Jeder hat eigene Dateien, dazu kommt der Ordner „Gemeinsam“ für alle.
- Aufgaben im Planer lassen sich auf „Nur für mich sichtbar“ stellen.
- Dein bisheriges Konto wird beim Update Admin und behält alle Daten. Vorher wird die Datenbank kopiert (data/homelab.db.bak-before-accounts).
- Das Backup unter Einstellungen ist jetzt ein Archiv mit allen Datenbanken. Wie man es zurückspielt, steht in der README.

## 1.4.1 – 17.12.2026

- Neuer Bereich Backups unter Proxmox: Er zeigt für jede VM und jeden Container das letzte Backup, dazu Aufträge und die letzten Läufe. Zusätzliche Rechte für den API-Token sind nicht nötig.
- Neue Meldungen, wenn ein Proxmox-Backup fehlschlägt, zu alt ist oder keins bekannt ist. VMs, die kein Backup brauchen, lassen sich ausnehmen.
- Nexus prüft alle sechs Stunden die Platten in Proxmox und meldet SMART-Fehler, defekte Sektoren, verschlissene SSDs, fehlende Platten und gestörte ZFS-Pools.
- Unter Hardware & Speicher stehen jetzt Temperatur und Betriebszeit der Platten.

## 1.4.0 – 17.12.2026

- Drucker mit SNMP zeigen Toner oder Tinte, Papierfächer, gedruckte Seiten und Störungen. Das geht über den Standard für Netzwerkdrucker und ist nicht an einen Hersteller gebunden.
- Neue Meldungen für Drucker: Toner oder Tinte fast leer, Papierstau, kein Papier, offene Klappe und andere Störungen. Die Grenze für den Füllstand ist allgemein und pro Gerät einstellbar.
- Geräte dürfen als „darf ausgeschaltet sein“ markiert werden. Dann gibt es keinen Alarm, wenn sie nicht antworten. Bei neuen Druckern ist das vorausgewählt.
- Geräte mit fehlerhaften SNMP-Antworten können die Abfrage nicht mehr endlos laufen lassen.

## 1.3.0 – 17.12.2026

- Netzwerkgeräte lassen sich mit SNMPv3 überwachen. Zugangsdaten legst du einmal als SNMP-Zugang an und wählst sie bei den Geräten und im Scan aus. Ein Knopf testet die Verbindung.
- CPU, RAM, Temperatur und Lüfter werden bei mehr Geräten erkannt, auch bei UniFi.
- Eigene Seite für jedes Gerät mit Verlauf über 24 Stunden, 7, 30 und 90 Tage, Ports und letzten Meldungen. Die Geräteliste zeigt Verfügbarkeit und Auslastung in Zeilen.
- Neue Meldungen: Auslastung und Temperatur über einem Schwellenwert, Neustarts, ausgefallenes SNMP und einzeln überwachte Ports. Wartungsfenster gibt es jetzt auch für Netzwerkgeräte.
- Neu im Netz: Nexus liest beim Router per SNMP, welche Geräte da sind, und zeigt alle, die noch nicht erfasst sind.
- Gespeicherte SNMP-Communitys und Passwörter werden nicht mehr an den Browser geschickt.

## 1.2.0 – 17.12.2026

- Neue Installationen fragen nach dem Anlegen des Kontos, welche Module du nutzen möchtest, mit Schnellauswahl für Homelab oder Alltag. Was du nicht wählst, läuft auch nicht im Hintergrund.
- Bestehende Installationen ändern sich nicht. Module schaltest du weiterhin unter Einstellungen → Module um.

## 1.1.0 – 17.12.2026

- Module abschaltbar: Unter Einstellungen → Module blendest du nicht gebrauchte Tabs aus. Ihre Prüfungen und Meldungen pausieren, die Daten bleiben erhalten.
- Hinweis auf neue Versionen unter Einstellungen → Updates, mit Änderungsliste. Die tägliche Prüfung lässt sich ausschalten.
- Am Handy wirft die eingeklappte Seitenleiste keinen Schatten mehr in den Bildrand.

## 1.0.0 – 17.12.2026

- Erste öffentliche Version.
