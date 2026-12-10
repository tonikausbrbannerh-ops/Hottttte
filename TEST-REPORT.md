# Prüfbericht für HotteAI 4.3.2

## Selbstentwicklung auf Basis von Pull Request 2

- Ausgangspunkt für den Programmieragenten ist der veröffentlichte 4.3.2-Stand `83dcd6c` aus Pull Request 2. Die Tests des bisherigen Sprachrelease sind weiter unten dokumentiert.
- Die vollständige Node-Suite bestand mit 127 Tests. Die Chromium-Hauptsuite bestand mit 21 Tests.
- Die Bedienung des GitHub-Programmierbereichs wurde in Chromium mit einer lokalen Test-API geprüft. Eine Vorlage füllt nur den Eingabeentwurf. Die Ansicht zeigt die gemeldeten Build- und Testergebnisse. Rückmeldungen überstehen einen Neuladevorgang und werden erst nach ausdrücklichem Speichern übernommen.
- Der Abnahmetest führt den vertrauenswürdigen Node-Runner in einer netzlosen Bubblewrap-Umgebung aus. Die erste Änderung an `math.js` scheitert an einer Assertion. Die Testdiagnose geht in die Reparatur ein. Die zweite Revision besteht, erscheint im ZIP und wird erst nach manueller Freigabe als Pull Request angeboten. Die Testadapter ersetzen Modell und GitHub. Separat geprüft sind die Speicherung nach Neustart und der Einsatz relevanter Erinnerung im nächsten Auftrag.
- Der neue Build-Helfer erzeugte lokal mit der festgelegten Wrangler-Version die Pages-Dateien und beide Worker-Bundles. Eine abweichende Worker-Build-Konfiguration wurde abgewiesen. Der gehostete Actions-Workflow und ein echter Modellauftrag bis zu einem GitHub-Pull-Request stehen aus. Die GitHub-Anmeldung dieser Umgebung wurde mit HTTP 401 abgelehnt.

## Vorheriger Sprachrelease

Ausgangspunkt ist der veröffentlichte Git-Stand `df0a45e` mit HotteAI 4.3.1. Die bisherigen Release-Änderungen sind im Änderungsverlauf dokumentiert. [Änderungsverlauf](CHANGELOG.md)

## Build und Regressionen

- `npm test` bestand 122 von 122 Prüfungen. Die Chromium-Hauptsuite `npm run test:browser` bestand 21 von 21 Prüfungen. Drei Chromium-Prüfungen zur App-Aktualisierung bestanden, darunter der Wechsel von einem früheren Build mit derselben Anzeigeversion 4.3.2. Die Browserregressionen für den bisherigen privaten Sprachdienst und dessen HeyGen-Anbindung bestanden ebenfalls.
- Wrangler bündelte beide bestehenden Worker im Probelauf. Beide lokalen Worker meldeten Version 4.3.2 und bestanden die Prüfungen für Zugriffsschutz und Browser-Origin. Ein Konfigurationstest sichert die beiden Worker-Namen, `keep_vars: true` und die bestehende `DEV_JOBS`-Bindung ab.
- Der isolierte Testdienst bestand alle acht Prüfungen mit Rootless Docker. Der Python-Sprachdienst bestand 22 Prüfungen. FFmpeg verarbeitete WAV, M4A, MP3, AAC und WebM. Die Prüfungen deckten das ausdrückliche Ersetzen und Löschen des Profils ab. Eine ungültige Ersatzaufnahme ließ das bestehende Profil verfügbar.
- Die Projekt-ZIP wurde in einem frischen Verzeichnis entpackt, mit `npm ci` installiert und mit `npm test` geprüft. Der erneute Release-Build reproduzierte sämtliche Paketdateien bytegenau.

## Direkte Spracherkennung und Sprachausgabe

Die öffentlichen Anbieterunterlagen wurden für Endpunkte, Modelle, Schlüsselberechtigungen und Tarifgrenzen geprüft. Groq dokumentiert den Transkriptionsendpunkt für `whisper-large-v3-turbo`. HeyGen dokumentiert den Streaming-Endpunkt für einen aktiven Klon, getrennte Schlüsselberechtigungen für Lesen und Generieren sowie insgesamt drei Turbo-Free-Generierungen pro regulärem direktem API-Workspace. [Groq](https://console.groq.com/docs/speech-to-text) · [HeyGen-Streaming](https://developers.heygen.com/docs/reference/stream-speech) · [HeyGen-Kontingent](https://developers.heygen.com/docs/voices/heygen-voice-speech#turbo-free)

Die gezielte Suite `node --test tests/voice-heygen.test.mjs tests/voice-groq.test.mjs` bestand 15 von 15 Prüfungen mit Anbieter-Testantworten. Sie prüft Freigaben, Größen- und Zeitgrenzen für Audio, die exakte private Stimmzuordnung sowie die Auslieferung des ersten HeyGen-Audioabschnitts vor den späteren Abschnitten. HeyGen liefert keinen Zähler für das verbleibende Turbo-Free-Kontingent. Die App unterscheidet die dokumentierte Kontingenterschöpfung von einem vorübergehenden Anfragelimit. [HeyGen-API-Spezifikation](https://developers.heygen.com/openapi/external-api.json)

Der gebündelte Chat-Worker bestand eine zusätzliche Prüfung in der Cloudflare-Laufzeit mit nachgestellten Anbieterantworten. Geprüft wurden HTTP 401 ohne gültigen Zugang, die freigegebene Browser-Origin, die zwischengespeicherte private Klonprüfung und die Weitergabe von 44,1-kHz-PCM-WAV-Abschnitten mit gültigem Abschlussereignis.

Die zwei direkten Sprachabläufe in `tests/direct-voice-browser.py` bestanden in Chromium und Linux-WebKit mit iPhone-13-Profil. Geprüft wurden automatische Stimmsuche mit dem vorhandenen Chat-Zugang, die Auswahl **HeyGen – Hotte** in beiden Menüs, getrennte Freigaben, Hörprobe, Streaming vor dem Streamende, Unterbrechung, automatisches Weiterhören und Kontingentmeldungen. Ein zusätzlicher Chromium-Test bestätigte die Umwandlung von MP3 zu PCM-WAV für den direkten Upload. Die Browser spielten Audio tatsächlich ab. Mikrofon und Anbieterantworten stammten aus Testdaten.

## Privater Stimmaufnahme-Entwurf

Die Profilprüfung `tests/voice-profile-browser.py` bestand in Chromium und Linux-WebKit mit iPhone-13-Profil. Sie prüfte den Klick auf das Einwilligungsfeld, Mikrofonberechtigung, Aufnahme mit virtuellem Audiogerät, Dateiauswahl, Wiedergabe ohne verbundenen Sprachdienst und die Wiederherstellung des Entwurfs nach Neuladen. Anschließend bestätigte der Test die ausdrückliche Übertragung und das Ersetzen an einem lokalen Dienst mit Testantworten. Das lokale Löschen und das Löschen des Profils am Sprachdienst wurden als eigene Vorgänge geprüft.

## Live geprüft und noch offen

- Die öffentliche HotteAI-Seite meldete am 10. Dezember 2026 Frontend 4.3.1. Der öffentliche Entwicklungs-Worker meldete 4.3.1 und akzeptierte den GitHub-Pages-Origin im Preflight. Der bestehende Chat-Worker antwortete auf den Preflight. Sein Header für erlaubte Anfragefelder enthält `X-Voice-Consent` erst im neuen Release-Build.
- Ein öffentlicher Aufruf des HeyGen-Stimmenverzeichnisses ohne Schlüssel lieferte HTTP 401. Der private Klon und das Groq-Konto warten auf einen authentifizierten Live-Durchlauf. Ein Probelauf auf einem physischen iPhone steht ebenfalls aus. Die Prüfungen erzeugten keine Sprach-API-Kosten.
- `main` ist geschützt. Der GitHub-Workflow für isolierte Tests ist vorhanden, und `hotteai/isolated-tests` muss noch als Pflichtstatus eingerichtet werden. Für die lokale Wiederholung mit den vertrauenswürdigen Tests von `main` wurden die Kandidatentests durch die unveränderten Dateien des Basiskommits ersetzt. Der GitHub-Zugang der Arbeitsumgebung lieferte HTTP 401. Ein GitHub-Actions-Lauf und eine produktive Veröffentlichung stehen aus.
