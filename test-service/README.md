# HotteAI-Testsystem für lokale Projekte

Das optionale Testsystem führt die vorhandenen Node-Tests eines lokalen Projekts aus. HotteAI 4.3.1 übergibt das Kandidaten-ZIP erst nach Freigabe. Der Dienst bindet sich an die Loopback-Adresse seines eigenen Rechners.

## Start

Erforderlich sind Python 3.11 oder neuer und ein lokaler Linux-Docker-Daemon mit Zugriff auf die angegebenen Containerlimits. Ein eigener Rootless-Daemon ist für diesen Dienst vorgesehen. Lade das festgelegte Node-Image einmal herunter.

    docker pull node:24.11.1-bookworm-slim@sha256:48abc13a19400ca3985071e287bd405a1d99306770eb81d61202fb6b65cf0b57

Setze HOTTEAI_TEST_ORIGIN auf den genauen Ursprung deiner App, einschließlich eines abweichenden Ports. Erzeuge einen privaten Zugangscode mit mindestens 32 Zeichen, beispielsweise mit dem folgenden Python-Befehl. Bewahre ihn getrennt von GitHub- und Anbieterzugängen auf.

    python3 -c 'import secrets; print(secrets.token_urlsafe(32))'

Starte den Dienst mit dem so erzeugten Zugangscode und dem tatsächlichen App-Ursprung.

    export HOTTEAI_TEST_ORIGIN='http://127.0.0.1:3000'
    export HOTTEAI_TEST_TOKEN='<dein erzeugter Zugangscode>'
    python3 test-service/server.py

Auf demselben Rechner lautet die Testsystemadresse `http://127.0.0.1:8790`. Für einen abweichenden Port ergänze `--port`. Erlaube der App bei einer Browserabfrage den Zugriff auf die lokale Testsystemadresse.

Für ein iPhone oder einen anderen Rechner verwende einen HTTPS-Reverse-Proxy mit gültigem Zertifikat, der an die Loopback-Adresse des Dienstes weiterleitet. Der Proxy muss `Authorization` und `Origin` weiterreichen sowie Uploads bis 32 MiB und eine Antwortzeit von mindestens 210 Sekunden zulassen. Setze `HOTTEAI_TEST_ORIGIN` auf den Ursprung der HotteAI-Web-App ohne Seitenpfad und ohne abschließenden Schrägstrich. Für die bestehende GitHub-Pages-Installation ist das `https://tonikausbrbannerh-ops.github.io`.

Öffne **Programmieren → Lokales Projekt → Programmierchat**, klappe **Isolierter Testdienst** auf und trage die Adresse sowie den getrennten Zugangscode ein. Vor dem Testlauf zeigt die App die Zieladresse und fragt nach Freigabe für das Kandidaten-ZIP.

## Ausführung

Der fest eingebaute Testtreiber sucht Node-Testdateien wie example.test.mjs, example.spec.js oder test.cjs in test/ und tests/ sowie ersatzweise im Projektstamm. Die Tests verwenden Node.js und bereits im ZIP enthaltene Module. Ein frischer Container läuft als Benutzer 1000 ohne Netz, Linux-Capabilities und Host-Zugangsdaten. Das Projekt und der separate Testtreiber sind schreibgeschützt eingehängt. Der Dienst installiert keine Pakete und startet ausschließlich den eingebauten Node-Testtreiber. Pfade für Git-Daten und übliche Zugangsdaten, Links sowie Spezialdateien führen zur Ablehnung des ZIP.

Ein Durchlauf erhält maximal 90 Sekunden, 512 MiB Arbeitsspeicher, eine CPU und 96 Prozesse. Das ZIP ist auf 32 MiB komprimiert, 64 MiB entpackt, 16 MiB je Datei und 5.000 Einträge begrenzt. Pro Dienst läuft ein Durchlauf gleichzeitig. Der Status „bestanden“ erfordert tatsächlich abgeschlossene Tests. Übersprungene oder fehlende Tests, ein nicht verfügbares Docker-Image und abgebrochene Durchläufe können keinen bestandenen Test ergeben. Die Ergebnisse beziehen sich auf den Testumfang der übergebenen Dateien.

## Schnittstelle und Prüfung

- GET /health prüft die Verbindung zum Dienst.
- POST /test erwartet die ZIP-Datei als application/zip und liefert Status, Protokoll und bei ausgeführten Tests deren Anzahl. Zulässige Teststatus sind passed, failed und unavailable.
- Origin muss HOTTEAI_TEST_ORIGIN entsprechen. GET und POST verlangen einen Bearer-Zugangscode. Vorab-Anfragen unterstützt der Dienst über OPTIONS.

Die lokalen Regressionstests laufen mit Python-Standardbibliothek. Die zusätzliche Docker-Prüfung sendet tatsächlich ausgeführte Testdateien an den HTTP-Endpunkt und überprüft das Ergebnis und die Isolation.

    python3 -m unittest discover -s test-service -v
    HOTTEAI_TEST_DOCKER=1 python3 -m unittest discover -s test-service -v
