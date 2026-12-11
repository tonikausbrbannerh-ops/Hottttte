# Änderungen in HotteAI

## 5.0.0 (Wartungskandidat)

- Vollständige Nutzeraufträge, konkrete Erfolgskriterien und bis zu drei Quellcode-Werkzeugrunden je Arbeitsphase.
- Quellenbelegte KI-Qualitätsprüfung, begrenzte Selbstkorrektur und Speicherung von Qualitätsbefunden getrennt von tatsächlichen Tests.
- Kontrollierte Wiederholung ungültiger Werkzeuganfragen und längere Zeitbudgets für Cloudflare AI.
- Konsistente Versionsnummern und neue Service-Worker-Revision; keine Änderungen an den Modellgewichten, Cloudflare-Secrets, Freigaberechten oder unabhängigen Test-Gates.
- Lokale Prüfungen dokumentiert; Freigabe erst nach Wartungstests und manuellem Review.

## 4.3.2

- **HeyGen – Hotte** ist über **Antwortstimme** auswählbar und verwendet den vorhandenen eigenen HeyGen-Klon über den Chat-Worker. HotteAI verwendet den eingerichteten Chat-Zugang und prüft die Stimme automatisch. Die App zeigt den Tarif und weist darauf hin, wenn HeyGen keinen numerischen Reststand übermittelt.
- Die Freigaben für Groq-Mikrofontranskription und HeyGen-Sprachsynthese gelten getrennt. Für HeyGen ist Turbo Free voreingestellt. Kostenpflichtige Sprachsynthese braucht eine ausdrückliche Freigabe am Worker und in der Sitzung.
- **Stimme testen** prüft die gewählte Sprachsynthese ohne Mikrofon. Chatterbox und die bisherigen Sprachprofile sind über **Privater Sprachdienst** erreichbar.
- **Eigene Stimme** speichert einen privaten Aufnahmeentwurf im Browser. Aufnehmen, Datei auswählen, Anhören und lokales Löschen sind auch offline verfügbar. Die Übertragung an den privaten Sprachdienst braucht eine separate Bestätigung.
- Die bestehenden Cloudflare-Builds starten nach dem manuellen Merge in `main`. Beide Worker behalten ihre Adressen, Secrets und Dashboard-Variablen. Der Entwicklungs-Worker verwendet weiterhin die `DEV_JOBS`-Bindung.

## 4.3.1

Ausgangspunkt ist der gesicherte Stand 4.3.0 mit der HeyGen-Erweiterung (`ce9fa39`).

### App und Aktualisierung

- **Versionen prüfen** zeigt den Stand der App und des Chat-Workers getrennt an. Kompatible Chat-Worker können den geschützten Cloud-Chat anbieten, während die Verfügbarkeit des Programmiermodells separat geprüft wird.
- Der Service Worker lädt den App-Shell vollständig und prüft die Versionsmarkierungen vor der Aktivierung. Vorbereitete Updates lassen sich unter **Versionen** aktivieren.
- Die Release-Prüfung kontrolliert die Versionsmarkierungen, vergleicht die Pages-Dateien mit dem Quellcode und paketiert die beiden vorgesehenen Worker-Bundles. Die Anleitung für das iPhone beschreibt Working Copy, Branch-Prüfung, GitHub Pages und die Cloudflare-Builds.

### Programmierbereich

- Der Programmierbereich nutzt die volle Ansicht. **Dateien** öffnet den Projektbaum. Auf schmalen Bildschirmen wechseln die Reiter zwischen Code und Programmierchat.
- Lokale Entwicklungsaufträge können zusätzlichen Projektkontext über begrenzte Dateiwerkzeuge ermitteln. Die App zeigt freizugebende Pfade im Programmierchat an und hält Auftragsverlauf und Rückfragen im Browser fest.
- **Auftrag diktieren** übernimmt erkannten Text des eingerichteten Sprachdienstes als bearbeitbaren Entwurf. Der Browser speichert bis zu fünf Sicherungspunkte und prüft Änderungen an den betroffenen Dateien bei der Wiederherstellung.
- Neun flach hochgeladene alte Kopien wurden im Repository-Stamm bereinigt. Die kanonischen Module und Tests liegen unter `dev/` und `tests/`.

## 4.3.0

Ausgangspunkt ist HotteAI 4.2.0 mit lokalem Projektimport und getrenntem GitHub-Entwicklungsbereich.

### Sprachgespräch

- **Sprachgespräch** erfasst das Mikrofon über Web Audio. Eine Sprechpause beendet den aktuellen Abschnitt. Nach der Antwort hört die App erneut zu, bis du das Gespräch beendest.
- Das Profil **Eigene Stimme** nimmt kurze Aufnahmen direkt auf oder importiert eine Audiodatei. Der Sprachdienst normalisiert die bestätigte Probe, speichert sie privat und bietet Zugriff zum Ersetzen und Löschen.
- Faster Whisper Small transkribiert die Mikrofonabschnitte. Chatterbox Multilingual erzeugt deutsches Audio aus der bestätigten Referenz. Beide Modelle laufen auf dem Betreiberrechner. Modellgewichte werden eigens installiert.
- Der lokale Dienst kann beim Start das Klonmodell und das gespeicherte Stimmprofil vorbereiten. Er verwendet abgeschlossene Clips für denselben Text und dieselbe Stimme aus einem begrenzten Arbeitsspeicher erneut.
- Der Sprachdialog bietet die Auswahl zwischen der voreingestellten lokalen Stimme und einem bereits vorhandenen eigenen HeyGen-Klon. Für HeyGen prüft der Dienst den privaten aktiven Klon und überträgt Audioabschnitte während der Generierung. Serverfreigabe und Sitzungsbestätigung entscheiden über den Anbieterwechsel. Kostenpflichtige Modelle brauchen eine eigene Freigabe.
- In Browsern mit Echounterdrückung kann neues Sprechen die Wiedergabe unterbrechen. Die Taste **Antwort unterbrechen** steht zusätzlich zur Verfügung. Der Dialog zeigt Berechtigungs-, Verbindungs- und Dienstfehler an.
- **Vorlesen** im Chat verwendet ebenfalls das Profil **Eigene Stimme**. Systemstimmen und lokal installierbare Piper-Stimmen stehen in den Einstellungen für Vergleichsproben zur Verfügung. Die bestehenden hochdeutschen und berlinisch-märkischen Textvarianten bleiben verfügbar.

### Entwickeln und prüfen

- Der Projektimport übernimmt Ordner oder ZIP-Dateien einschließlich ihrer relativen Pfade. Lokale Projekte und Entwicklungsaufträge verwenden denselben Browserspeicher. Bereits importierte Projekte werden weiter geöffnet.
- Der lokale Programmieragent legt einen Plan und ausgewählte Dateipfade vor. Er erhält freigegebene Textauszüge und kann in einem Auftrag mehrere Dateien erstellen, bearbeiten oder entfernen. Die Oberfläche zeigt Fortschritt, Fehler, Diff und einen Berichtsdownload.
- **Anhalten** und **Fortsetzen** verwenden den dauerhaft gespeicherten Arbeitsstand. Strukturfehler und fehlgeschlagene Prüfungen können bis zu zwei Korrekturschleifen auslösen. Eine spätere manuelle Änderung am Projekt erfordert einen neuen Abgleich vor der Übernahme.
- Erst die bestätigte Übernahme ändert die Dateien im Projekt. Sie speichert den letzten Stand für die Wiederherstellung. **Projekt-ZIP exportieren** enthält weiterhin den vollständigen aktuellen Projektstand.
- Ein optionaler Dienst führt echte Node-Tests mit festgelegtem Container und begrenzten Ressourcen aus. Projektarchiv, Testlauf und Änderung bleiben getrennt. Das Ergebnis unterscheidet Strukturprüfungen, bestandene und fehlgeschlagene Tests sowie Fälle ohne ausgeführten Test.

### Cloudflare, GitHub und Modelle

- Der Chat-Worker bietet `/code` mit der bestehenden Chat-Authentifizierung und einer ausdrücklichen Freigabe zur Übermittlung. Die App verwendet den Endpunkt auch ohne GitHub-Verbindung.
- Die Modellwahl kann im Automatikmodus zwischen einer kleineren Route für kurze Gespräche und einer größeren Route für komplexe Aufgaben, Code und Dokumente wählen. Anbieterwechsel hängen von der jeweiligen kostenlosen Konfiguration und den Freigaben ab.
- Der Entwicklungs-Worker akzeptiert eine mit Schrägstrich hinterlegte Origin-Konfiguration und sendet Browsern die kanonische Origin. Die authentifizierte Diagnose zeigt Konfiguration, Branch-Schutz und Workflow-Status. Durable Objects speichern Aufträge auch nach einem Neustart.
- Der GitHub-Ablauf arbeitet weiter mit einem separaten Kandidatenbranch und prüft das Testergebnis für dessen Commit. GitHub muss den obligatorischen Statuscheck auf `main` durchsetzen. Das Release liegt im getrennten lokalen Entwicklungsbranch.

### Dokumente und Audio im Chat

- Mehrfachanhänge bewahren Originale und den vollständig extrahierten Text im Browser auf. Das Textmodell erhält ausgewählte Auszüge. Chat-Backups enthalten den gespeicherten Dokumenttext. Originaldateien können einzeln heruntergeladen werden.
- PDF mit Textschicht, DOCX, XLSX, JSON, CSV und Quelltext werden für die Analyse aufbereitet. Bilder gehen über die vorhandene freizugebende Bildanalyse. Ganze ZIP-Projekte gehören in den Programmierbereich.
- Der verbundene Sprachdienst kann Audiodateien für den Chat transkribieren.

### Installation

- Das vollständige ZIP enthält Pages-Dateien mit ihrer Verzeichnisstruktur, beide Cloudflare-Worker-Bundles, die beiden optionalen Dienste und ihre Anleitungen.
- Der Service Worker lädt die neuen Browser-Module zusammen mit den integrierten Sprachproben im App-Shell.
- Die Erweiterung verwendet eine neue Cache-Kennung, damit vorhandene Browser den vollständigen App-Shell mit der neuen Stimmauswahl laden.

[Installation](README.md) · [Prüfbericht](TEST-REPORT.md) · [Grenzen und Voraussetzungen](LIMITS.md)
