# HotteAI 5.0.0: intelligentere Entwicklungsaufträge

Diese Erweiterung betrifft den GitHub-Entwicklungsagenten, nicht die Modellgewichte und nicht den normalen Chat. Sie ist für neue Aufträge ausgelegt; ältere gespeicherte Aufträge bleiben kompatibel, behalten aber teilweise ihr altes Antwortformat.

## Ablauf

1. Der Agent liest den Basisstand und bildet einen Plan mit 1–12 konkreten Erfolgskriterien. Diese werden bei der Programmierung und bei Korrekturen erneut berücksichtigt.
2. Der vollständige (maximal 8.000 Zeichen lange) Auftrag bleibt erhalten. Der Modellkontext ist auf 24.000 UTF-8-Bytes begrenzt; bei Platzmangel wird optionaler Kontext, gegebenenfalls auch ältere Quellabfrage-Ergebnisse, ausdrücklich gekürzt oder der Auftrag mit einer verständlichen Meldung unterbrochen. Der eigentliche Auftrag wird nicht in der Mitte abgeschnitten.
3. Pro Planungsphase, Datei und Prüfphase sind bis zu drei Runden mit je ein oder zwei lesenden Quellcodeabfragen vorgesehen. Die Ergebnisse werden im Zwischenstand gehalten. Leseabfragen haben weiterhin maximal 150 Zeilen; einzelne Texte können gekürzt sein. Ungültige, wiederholte und mit anderen Antwortformaten vermischte Abfragen werden abgewiesen, bei geeigneten Fehlern wird ein Korrekturversuch erlaubt. Die bestehende Obergrenze von sechs zusätzlichen Leserunden beim Programmieren bleibt erhalten.
4. Die Qualitätsprüfung erhält Auftrag, Erfolgskriterien, geplante und geänderte Pfade sowie Quellkontext. Ein neues positives Prüfurteil benötigt wörtliche Belege aus dem tatsächlich an das Modell übermittelten Kontext. Bei Markdown-Dokumentationen, deren Auftrag eine vorhandene Implementierungsdatei ausdrücklich nennt, ist zusätzlich ein Beleg aus mindestens einer dieser Dateien erforderlich. Das bestätigt nur, dass der zitierte Text vorhanden ist, nicht, dass die gesamte fachliche Bewertung korrekt ist.
5. Konkrete Mängel können höchstens zweimal pro Korrekturzyklus zur automatischen Nachbesserung führen. Wesentliche Unklarheiten verhindern den automatischen Commit. Nicht ausgeführte Tests werden nicht als bestanden dargestellt. Die KI-Bewertung ist keine eigenständige Testausführung und kein unabhängiger Sicherheitsnachweis.
6. Die bisherigen, unabhängig bestätigten GitHub-Regressionstests und die manuelle Pull-Request-Freigabe bleiben erforderlich. Kein Modell erhält neue Schreibrechte, keine Shell und keinen Zugriff auf geschützte Entwicklungsdateien.
7. Qualitätsbefunde und echte Testbefunde werden getrennt im Entwicklungsbericht und im begrenzten Programmiergedächtnis gespeichert. Auch nach einer fehlgeschlagenen KI-Qualitätsprüfung ohne Testlauf ist Nutzerfeedback möglich. Die Oberfläche zeigt Qualitätsbefunde getrennt von tatsächlichen Tests. Bei ähnlichen Folgeaufträgen werden passende frühere Erfahrungen ausgewählt. Das ist kontextbasiertes Lernen, kein Training der Modellgewichte.

## Modellanbieter

Cloudflare AI erhält 60 Sekunden statt 30 Sekunden Wartezeit; andere Anbieter je 25 Sekunden. Eine Modellanfrage hat insgesamt ein Zeitbudget von 90 Sekunden. Die bisherigen Freigabe- und Fallback-Regeln bleiben bestehen. Diese Zeitlimits garantieren keine Verfügbarkeit oder Kostenfreiheit. Der Timeout eines Cloudflare-Bindungsaufrufs begrenzt die lokale Wartezeit, nicht zwingend die Ausführung beim Anbieter. API-Schlüssel, verfügbare Modelle und Gratis-Kontingente müssen in den Anbieter-Dashboards geprüft werden.

## Praxistest nach Veröffentlichung

Neuen Entwicklungsauftrag starten:

> Erstelle docs/quality-check.md. Dokumentiere darin fünf korrekte Beispiele der öffentlichen Funktion calculate aus math.js, einschließlich Dezimalkomma, Bruch und Division durch null. Lies die Implementierung, prüfe die Beispiele eigenständig, verändere keine anderen Dateien und warte nach den isolierten Tests auf meine Freigabe.

Im Protokoll sollten ein Entwicklungsplan, bei Bedarf Quellkontext-Abfragen, Änderungen, die KI-Qualitätsprüfung mit Quellbelegen und erst danach der GitHub-Testlauf erscheinen. Bei Korrekturen erscheinen zusätzliche Qualitätsbefunde. Prüfe den Diff und den Entwicklungsbericht vor der Freigabe. Ein bewusst unveränderter Auftrag erzeugt keinen neuen getesteten Commit.

## Sicherheitsgrenzen

Keine automatische Veröffentlichung, keine neuen Provider-Zugänge, keine Änderungen an Zugangsdaten, Freigabestatus, `dev/github.js` oder dem unabhängigen Entwicklungsworkflow. Die Qualitätsprüfung ist ein zusätzliches Signal und ersetzt weder fachliche Kontrolle noch GitHub-Tests. Die normale Chatlogik bleibt unverändert. Frontend und beide Worker melden nach erfolgreicher Veröffentlichung die gemeinsame Produktversion 5.0.0. Ältere Prüfberichte bleiben historische Nachweise.
