# Prüfbericht für HotteAI 4.3.1

Release-Basis ist `ce9fa39` aus der HotteAI-Arbeitskopie. Der Änderungsverlauf dokumentiert den Vorgängerstand. [Änderungsverlauf](CHANGELOG.md)

## Build, Version und Aktualisierung

- `npm test` bestand 99 von 99 Prüfungen. Darunter sind drei Prüfungen für Serverversion und unterstützte Funktionen. Die Chromium-Hauptsuite `npm run test:browser` bestand 21 von 21 Prüfungen.
- Beide Worker wurden mit Wrangler 4.172.1 im Probelauf gebündelt. Die Paketprüfung kontrolliert die Versionsmarkierungen in App, Service Worker und npm-Metadaten. Eine eigene Prüfung bestätigte, dass sie veraltete Pages-Dateien, eine abweichende Versionsmarkierung und widersprüchliche npm-Versionen abweist. Der Test bestätigte auch, dass ein überzähliges altes Worker-Modul nicht ins ZIP gelangt.
- Zwei echte Chromium-Prüfungen mit Service Worker bestätigten die Übernahme eines älteren Offline-Caches und die Abweisung einer gemischten oder unvollständigen App-Version. Nach vollständigem Download und Aktivierung ließ sich die App erneut offline laden. Der Chat und ein angefangener Entwurf waren danach verfügbar.
- Das Release-ZIP enthält 115 Dateien, darunter 27 bytegenau mit den Quellen übereinstimmende Pages-Dateien und zwei Worker-Bundles mit Version 4.3.1. In einem frisch entpackten Verzeichnis bestanden `npm ci`, beide Worker-Builds, alle 99 Node- und 21 Chromium-Tests sowie beide Update-Prüfungen. Die ZIP-Integritätsprüfung war erfolgreich.

## Programmierbereich und lokale Daten

- `tests/project-agent-browser.py` bestand die Prüfungen in Chromium und Linux-WebKit mit iPhone-13-Profil. Der Ablauf prüfte die auftragsbezogene Freigabe von Projektübersicht und Quelltextauszügen, Auflisten, Suchen und Lesen in Unterordnern, eine Rückfrage über das Neuladen hinweg, den exakten Entwurf und ZIP-Export zweier Dateien, Ablehnung und Übernahme, Wiederherstellung und einen Folgeauftrag mit Projektkontext. Test-Upload und Übernahme hatten jeweils eine eigene Bestätigung. Die Oberfläche wurde auch mit 430 Pixeln verfügbarer Höhe für eine verkleinerte Ansicht geprüft.
- Im Chromium-Ablauf schickte der freigegebene Kandidatenstand sein ZIP über den echten authentifizierten HTTP-Dienst an Rootless Docker. Der Node-Test lief und bestand. Die Antwort des Programmiermodells kam aus einem Testadapter. Im WebKit-Lauf wurde der fehlende Testdienst als nicht verfügbar angezeigt. Die separate Testdienst-Suite mit Rootless Docker bestand acht von acht Prüfungen.
- `tests/workspace-state-browser.py` bestand in Chromium und Linux-WebKit. Geprüft wurden die Migration der lokalen Projektdaten von Schema 2 auf 3, fünf Wiederherstellungen, die Erhaltung späterer manueller Dateiänderungen, der normale Chat-Eingabebereich und das Verhalten bei begrenzter Ansichtshöhe.

## Sprachbedienung und Anbietergrenzen

- Der gesonderte Chromium-Test für **Diktieren** erfasste mit MediaRecorder einen 0,78 Sekunden langen WebM-Clip. FFmpeg dekodierte den Clip erfolgreich. Der Testadapter für den autorisierten privaten Transkriptionsdienst lieferte Text, den die App in den bearbeitbaren Auftrag einfügte. Während des Diktats wurde kein `/code`-Aufruf ausgelöst.
- Die Suite des Sprachdienstes bestand 21 von 21 Prüfungen. Die Chromium-Abläufe für das Sprachgespräch und HeyGen-Streaming bestanden ebenfalls. Für die Anbietermodelle verwendeten diese Browserprüfungen Testantworten. Eine Prüfung eines echten HeyGen-Kontos oder eines konkreten Klons erfordert dessen eingerichteten Zugang und die ausdrücklich genehmigte Nutzung.
- Ein weiterer Chromium-Lauf lud die Piper-Modelle **Thorsten** und **MLS · Hans** herunter und erzeugte mit beiden Stimmen im Offline-Modus vier auswertbare Audiosignale. Die Modelle wurden danach aus dem Testprofil entfernt.
- Die WebKit-Läufe verwendeten ein iPhone-Profil auf Linux. Für eine Prüfung auf einem physischen iPhone sind das Gerät und die dort eingerichteten Dienste erforderlich.

## Cloudflare und GitHub

- Beide Worker liefen in eigenen lokalen Wrangler-Prozessen. Autorisierte Versions- und Gesundheitsaufrufe, Origin-Prüfung und Abweisung ohne Zugriffscode waren erfolgreich geprüft. Die Chat-Gesundheitsprüfung zeigte die Fähigkeiten des Workers und gesperrte kostenpflichtige Routen. Der Chat-Worker wies einen `/code`-Aufruf ohne Übermittlungsfreigabe ab. Im Entwicklungs-Worker war die authentifizierte Liste über das Durable Object abrufbar.
- Die lesende Live-Prüfung zeigte auf GitHub Pages weiterhin App-Version 4.2.0. Der produktive Entwicklungs-Worker antwortete auf den Preflight mit der Browser-Origin `https://tonikausbrbannerh-ops.github.io` mit HTTP 403. Vor Freigabe der aktualisierten App muss die Origin-Konfiguration auf Cloudflare zum vorhandenen Pages-Ursprung passen. Der Deployment-Ablauf ist als manueller GitHub- und Cloudflare-Schritt dokumentiert. [Installation vom iPhone](INSTALLATION-IPHONE.md)
- Die Prüfung des veröffentlichten GitHub-Testskripts zeigte eine Abhängigkeit von der alten Navigation. Der Test erwartet beim Öffnen des Programmierbereichs unmittelbar die GitHub-Anmeldung. Im neuen Release öffnet sich zuerst die lokale Projektansicht. Die isolierte GitHub-Prüfung verwendet das Skript des vertrauenswürdigen Ausgangsstands. Für das erste Upgrade ist deshalb die in der Installationsanleitung beschriebene geprüfte Migration der Testgrundlage erforderlich. [Manuelles Upgrade und Branch-Schutz](INSTALLATION-IPHONE.md#4-github-pr%C3%BCfen-und-manuell-freigeben)
