# Sicherheit

## Unterstützte Versionen

Sicherheitskorrekturen gibt es nur für die jeweils neueste Version. Bitte aktualisiere vor einer Meldung auf den aktuellen Stand.

| Version | Unterstützt |
|---|---|
| neueste (siehe [CHANGELOG](CHANGELOG.md)) | ja |
| ältere | nein |

## Sicherheitslücke melden

Bitte melde Sicherheitslücken **nicht** in einem öffentlichen Issue.

Nutze stattdessen die private Meldung über GitHub: Reiter **Security** → **Report a vulnerability** ([direkt hier](https://github.com/Majesto1423/nexus-homelab/security/advisories/new)).

Hilfreich sind:

- betroffene Version und Modul (z. B. Netzwerk, Dateien, Anmeldung)
- Schritte zum Nachstellen
- was ein Angreifer damit erreichen kann
- ob die Lücke ohne Anmeldung ausnutzbar ist

## Ablauf

- Eingangsbestätigung innerhalb von 7 Tagen
- erste Einschätzung innerhalb von 14 Tagen
- Korrektur und Veröffentlichung eines GitHub Security Advisory, sobald eine bereinigte Version bereitsteht. Wer meldet, wird auf Wunsch genannt.

Nexus ist ein privates Projekt ohne Bug-Bounty.

## Einsatzrahmen

Nexus ist für das Heimnetz gedacht und nicht dafür, direkt im Internet erreichbar zu sein (siehe README, „Gut zu wissen“). Meldungen, die nur greifen, weil Nexus ungeschützt ins Internet freigegeben wurde, sind trotzdem willkommen, werden aber niedriger eingestuft.

Bekannte, bewusste Grenzen:

- Zugangsdaten zu angebundenen Diensten liegen unverschlüsselt in den Datenbanken unter `data/`. In einem Backup ohne Verschlüsselung stehen sie ebenfalls.
- Admins und wer Zugriff auf den Server hat, können über das Backup alle Daten lesen.
- Das Protokoll zeigt, was in Nexus geändert wurde. Wer Zugriff auf den Server hat, kann es verändern, und ein eingespieltes Backup bringt auch das Protokoll von damals zurück.

## Automatische Prüfungen

- [Dependabot](.github/dependabot.yml) meldet veraltete Pakete (npm, Docker, GitHub Actions).
- [CodeQL](.github/workflows/codeql.yml) prüft den Code bei jeder Änderung und wöchentlich.
- [OpenSSF Scorecard](.github/workflows/scorecard.yml) bewertet die Sicherheitspraktiken des Projekts.
