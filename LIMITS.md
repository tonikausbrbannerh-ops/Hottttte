# Voraussetzungen und Grenzen von HotteAI 4.3.1

## Sprachgespräch

- Der Browser braucht für den Mikrofonzugriff einen sicheren Ursprung und deine Erlaubnis. Der Sprachdienst muss vom verwendeten Gerät erreichbar sein. Auf einem iPhone nutze HTTPS für den Sprachdienst. HTTP steht für lokale Loopback-Adressen zur Verfügung.
- Die Unterbrechung während der Wiedergabe hängt von Mikrofon, Audiogerät und Echounterdrückung des Browsers ab. Die Taste **Antwort unterbrechen** bleibt verfügbar.
- Referenzaufnahmen gehören in den privaten Speicher des selbst gehosteten Dienstes. Verwende eine ausdrücklich erlaubte Aufnahme. Modellqualität, natürliche Prosodie und Stimmähnlichkeit hängen von der Aufnahme, dem Modell und der Hardware ab.
- Der verbundene Dienst verarbeitet Mikrofonabschnitte für die Transkription und die Chatantwort für die Sprachausgabe. Die Transkription geht als Nachricht in den gewählten Chatmodus ein.
- Die Stimmreferenz ist auf 6 bis 30 Sekunden und 20 MiB begrenzt. Ein Transkriptionsaufruf akzeptiert bis zu 90 Sekunden und 6 MiB Audio. Ein Aufruf zur Sprachsynthese verarbeitet bis zu 600 Zeichen. Das Modell für die eigene Stimme belegt rund 3,21 GB auf dem Dienstrechner. [Sprachdienst und Einstellungen](voice-service/README.md)
- Auf dem Testsystem mit zwei virtuellen CPUs dauerte der erste Modellaufruf für eine 3,64 Sekunden lange Hörprobe rund 132 Sekunden. Der Dienst verarbeitet jede Antwort abschnittsweise und spielt einen Abschnitt nach dessen Synthese ab. Reaktionszeit und Klang hängen von Modell, Referenz und Hardware ab. [Prüfbericht](TEST-REPORT.md)
- HeyGen benötigt Internetzugang, einen aktiven privaten Klon und ein verfügbares API-Kontingent. Reguläre API-Workspaces erhalten laut öffentlicher Dokumentation insgesamt drei Turbo-Free-Generierungen. Aktuelle Preise und Modellverfügbarkeit hängen vom HeyGen-Konto ab. Die veröffentlichte API beschreibt keinen Export des Klonmodells für lokale Synthese. [HeyGen-Kontingente](https://developers.heygen.com/docs/voices/heygen-voice-speech#turbo-free)

## Dateien und Dokumenttext

- Eine Nachricht nimmt bis zu 20 Dateien an. Für einzelne Dokumente gelten 20 MiB und 4 Millionen Zeichen extrahierter Text. Die Dokumente und Originaldateien bleiben im Browserprofil. Audio zur Transkription geht an den verbundenen Sprachdienst.
- Pro PDF verarbeitet der Reader bis zu 1.000 Seiten mit Textschicht. Für PDFs benötigt die App PDF.js. Scans brauchen zuvor eine Texterkennung. XLSX unterstützt bis zu 512 Tabellenblätter. Die Office-Parser berücksichtigen bis zu 10.000 Archiveinträge, 8 MiB je entpacktem XML-Teil und 64 MiB entpacktes XML insgesamt.
- Das Modell arbeitet mit einem begrenzten Satz ausgewählter Auszüge. Die lokale Speicherung hängt vom verfügbaren Browserspeicher ab.
- Der JSON-Export und -Import von Chats mit Dokumenttexten ist auf 50 MiB je Backup begrenzt. Originaldateien lassen sich im jeweiligen Chat herunterladen.

## Lokale Projekte und Tests

- Der Browser speichert lokale Projekte im aktuellen Browserprofil. Der verfügbare Speicher hängt vom Gerät ab. Beim bestätigten Modellaufruf kann der konfigurierte Anbieter den Auftrag und die ausgewählten Dateiauszüge erhalten. Ein Projekt hält bis zu fünf Sicherungspunkte der KI-Übernahmen. Weitere Versionen lassen sich als ZIP exportieren.
- Ein Entwicklungsplan umfasst höchstens zwölf Arbeitsschritte. Pro Auftrag sind maximal 24 geänderte Pfade, 768 KiB Änderungstext und zwei automatische Korrekturschleifen vorgesehen. Die weitere Ausführung benötigt einen geöffneten Browser.
- Die lokalen Dateiwerkzeuge unterstützen Auflisten, Suchen und Lesen. Pro Modellantwort sind drei Aufrufe möglich. Pro Arbeitsschritt oder Datei sind fünf Werkzeugrunden vorgesehen. Ein Auftrag hat insgesamt bis zu 48 Dateiwerkzeugaufrufe und drei Rückfragen. Pro Projekt speichert die App bis zu fünf frühere Auftragskontexte und 30 Gesprächseinträge lokal.
- Der integrierte Programmierbereich begrenzt den Testkandidaten auf 400 Dateien und 12 MiB. Der Testdienst hat eigene Grenzen für direkt eingereichte Archive.
- Der optionale lokale Testdienst verarbeitet ZIP-Aufträge bis 32 MiB komprimiert und 64 MiB extrahiert, mit höchstens 5.000 Einträgen und 16 MiB je Datei. Er berücksichtigt bis zu 96 Testdateien. Der Testcontainer läuft mit einer CPU, 512 MiB Arbeitsspeicher, ohne Netz und mit einem Laufzeitlimit von 90 Sekunden. Der Testlauf setzt Projekte voraus, deren Tests direkt mit dem eingebauten Node-Testsystem und den Projektdateien laufen. [Testdienst und Isolation](test-service/README.md)

## Cloud-Zugänge

- Für GitHub gelten der vom Entwicklungs-Worker konfigurierte Zielpfad und Basisbranch. Die Zugangsdaten liegen als Worker-Secrets. Für die Absicherung des Produktionsbranches muss auf GitHub der erforderliche Statuscheck `hotteai/isolated-tests` eingerichtet sein.
- Der Browserzugriff verlangt eine zur App passende Cloudflare-Origin. Anbieter-Kontingente hängen vom jeweils freigeschalteten Konto ab.
- Die App prüft die Chat- und Programmierfähigkeiten des verbundenen Workers getrennt. Für ältere Worker ohne Fähigkeitsangaben gelten die Mindestversionen 3.2.0 für den geschützten Cloud-Chat und 4.3.0 für die lokale Programmierung über `/code`.
