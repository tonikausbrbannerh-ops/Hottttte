# HotteAI 3.2.6

HotteAI ist eine deutschsprachige Web-App für GitHub Pages. Chats, Projekte, Einstellungen und Gedächtnis liegen im Browser. Der Cloud-Modus nutzt einen geschützten Cloudflare Worker. Im Gerätemodus läuft die Text-KI direkt im Browser.

HotteAI prüft vollständige mathematische Gleichungen. Wenn die Rechenprüfung einen Entwurf verwirft, ersetzt der Prüfhinweis den Entwurf und die Werkzeugergebnisse bleiben im Protokoll. Unterbrochene Tabellenzeilen lassen sich fortsetzen. Wenn du das Rechenwerkzeug im Cloud-Modus ausdrücklich verlangst, liefert HotteAI erst nach einer erfolgreich ausgeführten Berechnung Antworttext. Für gleichzeitige Recherche verwendet dieser Modus Wikipedia als Kontext.

Im Chat steht das Ergebnis mit einer kurzen Begründung. **Werkzeuge & Qualitätsprüfung** öffnet die ausgeführten Rechnungen und Prüfergebnisse. Einen ausführlichen Rechenweg kannst du direkt in deiner Frage anfordern.

Die dunkle Oberfläche führt Chat, Einstellungen, Gedächtnis und Rechner in einem gemeinsamen Design zusammen. Während einer Anfrage zeigt die Orbit-Anzeige den aktuellen Arbeitsstatus. Die Grafik und die Stile gehören zum Offline-Paket.

## HotteAI öffnen

Die App kennt bereits die Adresse des produktiven Workers. Bestehende Benutzer öffnen dieselbe GitHub-Pages-Adresse in ihrem bisherigen Browserprofil. HotteAI übernimmt dort gespeicherte Chats, Projekte, Gedächtnis, Einstellungen und einen gemerkten Zugang. Beim Start im Cloud-Modus prüft sie einen gespeicherten Zugang über die Modellliste. Eine Chat-Anfrage entsteht dabei nicht.

Auf einem neuen Gerät öffnest du **Einstellungen & Modelle**, gibst einmalig den privaten HotteAI-Zugangscode ein und tippst auf **Cloud verbinden**. Wenn du einen eigenen Worker verwendest, findest du das Adressfeld unter **Eigene Worker-Adresse**. Im Gerätemodus brauchst du keinen Cloud-Zugang.

[HotteAI öffnen](https://tonikausbrbannerh-ops.github.io/Hottttte/)

## Bestehende Installation aktualisieren

1. Aktualisiere den bestehenden GitHub-Pages-Pfad mit den App-Dateien in diesem Projekt. Der Service Worker lädt das neue Paket beim nächsten Online-Besuch. Öffne die App anschließend erneut, falls noch die vorherige Version angezeigt wird. Im Kopfbereich sollte **HotteAI 3.2.6** stehen.
2. Lass den mit GitHub verbundenen Cloudflare Worker aus demselben Commit bauen. Für eine manuelle Veröffentlichung enthält `wrangler.json` den bestehenden Worker-Namen `hotteai-05d1`. `wrangler deploy` bündelt seine JavaScript-Module. `keep_vars` erhält die vorhandenen Dashboard-Variablen. `APP_TOKEN`, Anbieter-Secrets und den bisherigen erlaubten Ursprung weiterverwenden.
3. Der Verbindungstest unter **Einstellungen & Modelle** zeigt die aktive Worker-Version. Für 3.2.6 sollte dort **Server 3.2.6** stehen.

Chat-Backups enthalten Chats und Gedächtnis. Die Anbieter-Schlüssel bleiben im Worker. Der private Zugangscode wird separat vom Chat-Backup gespeichert. Backups gehören in einen privaten Speicher.

## Vorlesen mit Hotte

Unter **Einstellungen & Modelle → Vorlesen** ist Hotte voreingestellt. Er liest berlinisch-märkisch, etwas ruhiger und mit niedrigerer Tonhöhe. **Hörprobe abspielen** hilft bei der Auswahl der deutschen Systemstimme. Die Einstellung **Standard** liest hochdeutsch vor. Klangfarbe und Stimmauswahl hängen von den verfügbaren Stimmen des Geräts ab. Im Gerätemodus verwendet HotteAI ausschließlich als lokal verfügbare deutsche Stimmen.

Menüs, Dialoge und neue Nachrichten haben kurze Übergänge. HotteAI berücksichtigt die Systemeinstellung **Bewegung reduzieren**.

## KI auf dem iPhone

Wähle unter **Einstellungen & Modelle** den lokalen Modus. Der genaue Rechner und die direkten Befehle `!rechnen` und `!finanz` funktionieren sofort im installierten App-Shell. Für lokale Textantworten lädst du einmalig das Modell Qwen2.5 0.5B und seine Laufzeit herunter (rund 297 MB). Safari benötigt WebGPU und ausreichend Gerätespeicher. Wenn Safari Modell- oder App-Daten bereinigt, ist eine erneute Installation nötig.

Nach der Installation berechnet das iPhone Textantworten aus lokal gespeichertem Modell und lokalem Chat-Kontext. Dadurch bleiben Groq, der Cloudflare Worker und die Ersatzanbieter im Gerätemodus außen vor. Web-Recherche, Gemini-Bildanalyse und Browserdienste mit Netzwerkbedarf stehen dort nicht zur Verfügung. Wechsel für diese Funktionen ausdrücklich in den Cloud-Modus. Wenn du HotteAI vom Home-Bildschirm startest, installiere das Modell in dieser Ansicht. Safari und die Home-Bildschirm-App können getrennte Speicher verwenden. Prüfe danach einen App-Neustart im Flugmodus.

## Cloud-Verbindungen und Kosten

Ein API-Schlüssel allein schaltet keine KI-Anfragen frei. Für jedes Ziel setzt du die entsprechende `*_FREE_ONLY=true`-Variable erst, nachdem du für den verwendeten Schlüssel beziehungsweise das Projekt ein reines Gratis-Kontingent ohne automatische Abrechnung bestätigt hast. HotteAI kann die Abrechnungseinstellungen eines fremden Anbieter-Kontos aus einem API-Schlüssel nicht ableiten.

| Ziel | Benötigte Konfiguration für einen kostenfreien Einsatz |
| --- | --- |
| Groq-Chat | `GROQ_API_KEY` als Secret und `GROQ_FREE_ONLY=true` |
| Ersatzmodell bei Groq | Im Automatikmodus kann HotteAI beim gleichen verifizierten Gratiszugang zwischen GPT-OSS 20B und 120B wechseln. Der Worker kann die Ersatzmodelle über `GROQ_FALLBACK_MODELS` festlegen. |
| Cerebras | `CEREBRAS_API_KEY` als Secret, `CEREBRAS_MODEL` und `CEREBRAS_FREE_ONLY=true` |
| Gemini-Chat | `GEMINI_API_KEY` als Secret, `GEMINI_MODEL` und `GEMINI_FREE_ONLY=true` |
| Allgemeine Groq-Websuche | `ENABLE_WEB=true`, `WEB_FREE_ONLY=true` und freigegebener Groq-Chat |
| Gemini-Bildanalyse | `ENABLE_IMAGE_ANALYSIS=true`, `GEMINI_API_KEY` als Secret, `GEMINI_VISION_MODEL` und `VISION_FREE_ONLY=true` |

Für anbieterübergreifende Ersatzrouten müssen `ENABLE_PROVIDER_FALLBACK=true` im Worker und die Freigabe für Ersatzanbieter in der App aktiv sein. Die Frage und der gewählte Kontext können dann an die eingerichteten Alternativen gesendet werden. Potenziell kostenpflichtige Routen benötigen zusätzlich `ENABLE_PAID_USAGE=true` im Worker und eine ausdrückliche Freigabe in der App. Ohne diese Freigaben bleiben Routen mit unbekannten Kosten gesperrt. Prüfe Modellpreise und Konto-Budgets vor der Freigabe.

HotteAI zeigt Netzwerkfehler, Zeitüberschreitungen, JSON- und Antwortfehler sowie HTTP-Fehler getrennt an. Bei vorübergehenden Fehlern versucht der Worker höchstens eine automatische Wiederholung je Route und Arbeitsschritt, insgesamt höchstens acht Upstream-Anfragen je Chat-Aufruf. Er prüft freigegebene Ausweichrouten und respektiert kontoweit geltende Anbietersperren für alle Modelle desselben Zugangsschlüssels. Wenn Werkzeug- oder Rechercheergebnisse vorliegen, wartet ein verifizierter Gratiszugang einmal bis zu 65 Sekunden auf die bestätigte Erneuerung des Tokenkontingents. Währenddessen zeigt die App die Wartezeit im Chat an. Bekannte Sperren gelten auch für Folgeaufrufe in derselben Worker-Instanz. Die Anzeige meldet verfügbare Kontingentdaten aus Anbieter-Headern. Die Erreichbarkeit der Groq-Modellliste allein sagt nichts über das verbleibende Chat-Kontingent aus.

Bei einer Unterbrechung speichert die App bereits übertragene Rechen- und Rechercheergebnisse. **Fortsetzen** kann diese Ergebnisse bis zu 24 Stunden für die ursprüngliche Anfrage wiederverwenden. Ein zufälliges Workersecret `CHECKPOINT_SECRET` hält Zwischenstände auch bei Wechsel eines API-Schlüssels gültig. Ohne dieses Secret signiert der Worker mit einem der vorhandenen Anbieter-Schlüssel.

Die optionale Web-Recherche nutzt standardmäßig Wikipedia. Wenn die eigens freigegebene allgemeine Websuche ausfällt, versucht HotteAI, vorhandene Suchergebnisse und die freigegebenen Ersatzrouten zu nutzen. Quellen und Rechercheumfang stehen im Antwortbereich.

## Rechner, Gedächtnis und Dateien

- **Rechnen** öffnet den lokalen Rechner. Für mehrere exakte Ausdrücke im Worker `!rechnen 1/3; sqrt(2); 2^10` eingeben. `!finanz` verwendet neun durch Semikolon getrennte Werte in dieser Reihenfolge: Mitarbeiter, Wochenstunden, Bruttostundenlohn, Arbeitgebernebenkosten in Prozent, abrechenbarer Anteil in Prozent, Kundenpreis je Stunde, monatliche Fixkosten, monatliche Fahrtkosten und Wochen pro Jahr. Der Worker gibt ausgeführte Berechnungen separat aus. Bei einer offenen Textaufgabe bleiben die Wahl der Formel und die Annahmen prüfbedürftig.
- **Gedächtnis** speichert manuell hinterlegte Fakten im Browser. Die optionale Übernahme früherer Gespräche sucht innerhalb desselben Projekts und übermittelt kurze relevante Auszüge. **Browserspeicher schützen** bittet den Browser, die Daten vor automatischer Bereinigung zu schützen. Browserprofil und Website-Adresse bestimmen weiterhin, wo die Daten liegen.
- Dokumente lassen sich als Textdatei, PDF mit Textschicht, DOCX oder XLSX anhängen. Die App liest DOCX-Absätze und Tabellen sowie gespeicherte Zellwerte aus bis zu zwölf XLSX-Tabellenblättern.
- Beim Senden eines Bildes im Cloud-Modus fragt die App nach Freigabe und sendet das verkleinerte Bild und die Frage an Gemini. Das Bild bleibt aus dem gespeicherten Chat und dem Backup ausgeschlossen.
- Die Antwortaktionen erzeugen `.docx` für Word und `.xlsx` aus Antworttabellen. **PDF / Drucken** öffnet die Druckansicht, in der der Browser als PDF speichern kann. PDF-Analyse verarbeitet vorhandenen Text und benötigt PDF.js. Scans ohne Textschicht benötigen OCR.

## Automatisierte Tests

Führe die Worker- und Browser-Tests aus einem Projektordner mit dem Unterordner `tests/` aus. Sie simulieren Anbieter und verwenden keine echten Zugangsschlüssel.

```sh
node --test --test-isolation=none tests/*.test.mjs
python3 tests/browser.py
```

Der Browser-Test benötigt Python mit Playwright und Chromium. Für eine lokale Vorschau der Oberfläche genügt `python3 -m http.server 3000`.
