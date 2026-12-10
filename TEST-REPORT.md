# Prüfbericht für HotteAI 4.3.0

Release-Basis ist `4aba204` aus `tonikausbrbannerh-ops/Hottttte`. Die Prüfungen liefen mit Node.js 24.22.3, Python 3.12.14 und Chromium 156.0.8078.79 gegen die lokale Release-Arbeitskopie.

Der Stand vor der HeyGen-Erweiterung ist Commit `ae5137e`. Die getrennte Sicherungs-ZIP wurde vor der Erweiterung erstellt. Die 41 geänderten Dateien des Sicherungscommits wurden bytegenau mit der ZIP abgeglichen.

## JavaScript und Browser

`npm test` bestand 96 von 96 Prüfungen. Dazu zählen die Authentifizierung, die Freigabe zur Übermittlung von Code, die ausdrückliche Aktivierung kostenloser Ersatzanbieter, Dokumentgrenzen, Projektarchive und bestehende Chatfunktionen.

Die Chromium-Hauptsuite bestand nach der Erweiterung 21 von 21 Prüfungen. Sie deckt unter anderem den Import eines ZIP mit 60 Ordnern, die Suche in Dokumenten, Änderungen und Rückkehr zum vorherigen Projektstand sowie den separaten Entwicklungs-Worker ab. Externe Modell- und GitHub-Antworten stammen in dieser Suite aus Testadaptern.

Zusätzliche Prüfungen in Chromium und Linux-WebKit mit iPhone-Profil bestätigten das Anhalten eines lokalen Auftrags, das Fortsetzen nach Neuladen, die Korrektur eines fehlerhaften Modell-JSON und die gemeinsame Übernahme mehrerer Dateien. Dabei wurde IndexedDB des Browsers verwendet. Modell und Testdienst wurden für diese Prüfungen durch Testadapter ersetzt.

## Build und Offline-Dateien

`npm ci` installierte die festgeschriebenen npm-Abhängigkeiten. `npm run build` bündelte beide Worker mit Wrangler 4.172.1 im Probelauf. Der Entwicklungs-Worker enthielt die `DEV_JOBS`-Bindung. Beim Test der Service-Worker-Installation entsprachen alle 25 Cache-Routen den bereitgestellten Pages-Dateien und der Startseite. Dazu gehörten die neuen Module für Dokumente, Sprachgespräche und lokale Entwicklungsaufträge sowie beide Sprachproben.

Die ZIP-Integritätsprüfung war erfolgreich. Alle 26 Pages-Dateien stimmten bytegenau mit ihren Quellen im Archiv überein. In einem frisch entpackten Verzeichnis liefen die npm-Installation, beide Worker-Builds und die Browserprüfung für Sprachgespräche erfolgreich. Chromium aktualisierte außerdem den Service Worker vom gesicherten Stand auf die HeyGen-Erweiterung. Nach dem Wechsel lud der Browser die neue Auswahl auch offline und zeigte die lokale Stimme als Standard.

## Lokaler Entwicklungs-Worker

Im Wrangler-Entwicklungsserver 4.172.1 ergab die kanonische Browser-Origin für eine Konfiguration mit abschließendem Schrägstrich HTTP 204 mit genau passendem `Access-Control-Allow-Origin`. Eine fremde Origin ergab HTTP 403. Ein Aufruf ohne Zugriffscode ergab HTTP 401.

Der authentifizierte Diagnoseaufruf erreichte das Durable Object. Ein Testauftrag stoppte erwartungsgemäß wegen des fehlenden GitHub-Secrets. Nach vollständigem Neustart des Workers war derselbe Auftrag als blockiert verfügbar und ließ sich unter derselben ID fortsetzen. Die Prüfung umfasst die lokale Zugriffskontrolle, Konfigurationsdiagnose und Persistenz. Schreibzugriff auf GitHub, ein produktiver PR-Lauf und Freigabe auf GitHub erfordern die eingerichtete Live-Verbindung.

## Isolierter Testdienst

`HOTTEAI_TEST_DOCKER=1 python3 -m unittest discover -s test-service -v` bestand alle acht Prüfungen mit Rootless Docker. Der HTTP-Dienst startete reale Node-Testprozesse für erfolgreiche und fehlschlagende Testfälle. Geprüft wurden auch die Abweisung ungültiger Archivpfade, die Zugriffskontrolle, die Behandlung übersprungener oder gar nicht ausgeführter Tests und die Begrenzung des Containerzugriffs. Die Ausgaben unterscheiden ausgeführte Tests von einem Testlauf ohne verwendbares Ergebnis.

Im vollständigen Browserablauf bestätigte der Chromium-Test den Upload eines Kandidaten-ZIP an den echten authentifizierten HTTP-Dienst. Ein Node-Test im festgeschriebenen Docker-Image bestand mit 1 von 1 Prüfungen und meldete eine Dauer von 64,7 ms. HotteAI zeigte Prüfprotokoll und Diff vor der getrennten Freigabe zur Übernahme. Die Antwort des Programmiermodells kam aus einem Testadapter.

## Sprachdienst und Sprachgespräch

`python3 -B -m unittest discover -s voice-service -v` bestand 21 von 21 Prüfungen. Sie decken Zugriffsschutz, Einwilligung, Größenbegrenzungen, Anlage und Löschung von Profilen, den Umgang mit fehlenden Modellgewichten und die Transkription einer M4A-Datei mit FFmpeg und einem Modell-Testadapter ab. Die Prüfungen der Erweiterung umfassen außerdem den lokalen Warmstart, Profilwechsel und begrenzte Cache-Größe sowie HeyGen-Zugriffsschutz und Streaming.

Der lokale Dienst transkribierte zusätzlich eine rund elf Sekunden lange deutsche Piper-Hörprobe aus dem Paket über den authentifizierten `/transcribe`-Endpunkt. Dabei lief das festgeschriebene Faster-Whisper-Small-Modell tatsächlich auf der CPU mit int8. Teile des gesprochenen Dialekts erschienen im Transkript als Hochdeutsch. Der mit `strace` beobachtete Netzwerkverkehr blieb auf Loopback beschränkt.

Die separate Chromium-Prüfung `python3 -B tests/voice-conversation-browser.py` bestand. Sie verwendet deterministische Testdaten für das Mikrofon und nachgestellte Chat- und Sprachdienst-Antworten. Sie prüft die Bedienung in der App einschließlich Profilverwaltung, Gesprächsstart, Audiowiedergabe, Unterbrechung, Fortsetzung nach HTTP 429 und Ende. Ein separater Browserlauf prüfte den AudioWorklet mit synthetischen Audiodaten.

Der Sprachgespräch-Ablauf bestand auch in Linux-WebKit 26.5 mit iPhone-13-Profil. Der Browser absolvierte drei Gesprächsrunden, Unterbrechen, Wiederholung nach HTTP 429 und Neustart. Die Prüfung verwendete synthetische Mikrofon-Testdaten und nachgestellte Antworten der Dienste.

Ein Chromium-Test bestätigte den direkten Einstieg über **Antwortstimme einstellen** und die Begrenzung auf einen vorbereiteten Folgeabschnitt beim lokalen Vorlesen. Stopp beendete die Wiedergabe. Die vorhandenen Piper-Vergleichsstimmen Thorsten und MLS · Hans erzeugten nach Installation und Wechsel in den Offline-Modus vier auswertbare Audiosignale in Chromium. Die Modelle wurden danach aus dem Testprofil entfernt.

Für die Prüfung der eigenen Stimme wurde aus der ausdrücklich freigegebenen Aufnahme „Vorwort“ eine 12,7 Sekunden lange Referenz vorbereitet. Die erste Synthese scheiterte beim Laden der Audio-Wasserzeichenbibliothek. `resemble-perth` 1.0.1 benötigt dafür `pkg_resources`. Das Clone-Setup verwendet nun das kompatible `setuptools` 80.10.2.

Der authentifizierte `/synthesize`-Aufruf erzeugte mit dieser Referenz und Chatterbox Multilingual 0.1.7 tatsächlich die Hörprobe „Moin! Ick bin Hotte. Schön, dass du da bist.“ Das Ergebnis ist eine 3,64 Sekunden lange Mono-WAV-Datei mit 24 kHz und 16 Bit PCM. Der Kaltstart mit Synthese dauerte 132,3 Sekunden auf dem Testsystem mit zwei virtuellen CPUs. `strace` erfasste keine ausgehenden IP-Verbindungen oder IP-Datagramme. Das anschließende Löschen des Stimmprofils über den Dienst war erfolgreich. Bei einer separaten lokalen Spracherkennung wurde „Ick“ zu „ich“ normalisiert und „Hotte“ als „heute“ erkannt. Aufnahme und Ausgabe liegen getrennt vom Projektarchiv.

Mit dem erweiterten Dienst und `--prewarm-clone` dauerte die Vorbereitung des Modells und des gespeicherten Profils 26,63 Sekunden. Die erste neue Ausgabe „Moin, Toni!“ dauerte nach der Vorbereitung 42,39 Sekunden und erzeugte 1,92 Sekunden WAV. Eine identische Wiederholung lieferte dieselben Bytes nach 7,2 Millisekunden. Beide Vergleichsläufe verwendeten unterschiedliche Texte und ergeben deshalb keinen direkten Vergleich der Synthesegeschwindigkeit.

Für Klang und Stimmähnlichkeit steht die separate Hörprobe zur Beurteilung bereit. Für die Kombination aller echten Dienste auf einem physischen iPhone oder Android-Gerät liegt kein Test vor.

## HeyGen-Streaming

In der HTTP-Prüfung erhielt der Client einen Audioabschnitt über den authentifizierten Sprachdienst, bevor der Test-Upstream den nächsten Abschnitt lieferte. Die Python-Tests prüften zusätzlich die Voraussetzung eines aktiven privaten Klons, die separate Kostenfreigabe, die Zuordnung der API-Header, begrenzte Streaming-Antworten und bereinigte Fehlermeldungen nach Streambeginn. Ein zweiter HeyGen-Auftrag wurde während einer laufenden Anfrage abgewiesen. Lokale Erkennung blieb währenddessen funktionsfähig.

Chromium und Linux-WebKit mit iPhone-13-Profil dekodierten und spielten die WAV-Abschnitte über Web Audio ab, während der gestaffelte HTTP-Teststream noch lief. Die beiden Abschnitte schlossen im Wiedergabeplan mit einer Abweichung von weniger als fünf Millisekunden aneinander an. Die Prüfung deckte die ausdrückliche Auswahl und Freigabe, den lokalen Standard nach Neuladen, die weiterhin lokale Spracherkennung und eine verständliche Meldung bei kaputtem Audiostream ab. Die HeyGen-Antworten und das Testmikrofon stammten aus Testdaten. Für die Prüfungen wurde kein HeyGen-Kontingent verbraucht. Die Prüfung des konkreten HeyGen-Kontos und Klons setzt eine eingerichtete und freigegebene Verbindung voraus.

## Aktuell veröffentlichte Infrastruktur

Die Live-Prüfung am 10. Dezember 2026 war lesend. GitHub Pages lieferte App-Version 4.2.0. Der Cloudflare-Entwicklungs-Worker antwortete beim `OPTIONS`-Aufruf auf `/api/dev` mit HTTP 403 für `Origin: https://tonikausbrbannerh-ops.github.io`. Die Gegenprobe mit einem zusätzlichen abschließenden Schrägstrich ergab HTTP 204. Browser verwenden die reguläre Origin ohne Schrägstrich. Der Zustand lässt sich im Cloudflare-Dashboard über `DEV_FRONTEND_ORIGIN` prüfen und korrigieren.

Der öffentliche GitHub-Status für `main` meldete Branch-Schutz und einen aktiven Workflow. Die öffentlich auslesbaren erforderlichen Statuschecks und Branch-Regeln enthielten `hotteai/isolated-tests` noch nicht. Dieser Statuscheck gehört zur serverseitigen Absicherung des Produktionsbranches. [GitHub-Repository](https://github.com/tonikausbrbannerh-ops/Hottttte)
