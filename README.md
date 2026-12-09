# HotteAI 3.2

HotteAI ist eine deutschsprachige Web-App für GitHub Pages. Chats, Projekte, Einstellungen und Gedächtnis liegen im Browser. Der Cloud-Modus nutzt einen geschützten Cloudflare Worker. Im Gerätemodus läuft die Text-KI direkt im Browser.

## Bestehende Installation aktualisieren

1. Stelle den **vorhandenen** Worker mit `wrangler deploy` aus diesem Ordner bereit. Wrangler bündelt seine JavaScript-Module. `wrangler.json` enthält den vorhandenen Worker-Namen. Lasse den erlaubten `ORIGIN` auf der bestehenden Pages-Adresse und übernimm `APP_TOKEN` sowie die vorhandenen Anbieter-Secrets. Setze die unten beschriebenen Kostenfreigaben, bevor du den Cloud-Modus nutzt.
2. Stelle `index.html`, `sw.js`, `manifest.webmanifest`, `icon.png`, `math.js`, `local-model.js` und `local-model-worker.js` unter dem bisherigen GitHub-Pages-Pfad bereit.
3. Öffne dieselbe HTTPS-Adresse im bisherigen Browserprofil. So greifen die bisherigen Chats, Einstellungen und gespeicherten Zugangsdaten weiterhin. Der Service Worker aktualisiert die App-Dateien beim nächsten Online-Besuch. Öffne die App anschließend erneut, falls noch die vorherige Version angezeigt wird.

Chat-Backups enthalten Chats und Gedächtnis. Die Anbieter-Schlüssel bleiben im Worker. Der private Zugangscode wird separat vom Chat-Backup gespeichert. Backups gehören in einen privaten Speicher.

## KI auf dem iPhone

Wähle unter **Einstellungen & Modelle** den lokalen Modus. Der genaue Rechner und die direkten Befehle `!rechnen` und `!finanz` funktionieren sofort im installierten App-Shell. Für lokale Textantworten lädst du einmalig das Modell Qwen2.5 0.5B und seine Laufzeit herunter (rund 297 MB). Safari benötigt WebGPU und ausreichend Gerätespeicher. Wenn Safari Modell- oder App-Daten bereinigt, ist eine erneute Installation nötig.

Nach der Installation berechnet das iPhone Textantworten aus lokal gespeichertem Modell und lokalem Chat-Kontext. Dadurch bleiben Groq, der Cloudflare Worker und die Ersatzanbieter im Gerätemodus außen vor. Web-Recherche, Gemini-Bildanalyse und Browserdienste mit Netzwerkbedarf stehen dort nicht zur Verfügung. Wechsel für diese Funktionen ausdrücklich in den Cloud-Modus. Wenn du HotteAI vom Home-Bildschirm startest, installiere das Modell in dieser Ansicht. Safari und die Home-Bildschirm-App können getrennte Speicher verwenden. Prüfe danach einen App-Neustart im Flugmodus.

## Cloud-Verbindungen und Kosten

Ein API-Schlüssel allein schaltet keine KI-Anfragen frei. Für jedes Ziel setzt du die entsprechende `*_FREE_ONLY=true`-Variable erst, nachdem du für den verwendeten Schlüssel beziehungsweise das Projekt ein reines Gratis-Kontingent ohne automatische Abrechnung bestätigt hast. HotteAI kann die Abrechnungseinstellungen eines fremden Anbieter-Kontos aus einem API-Schlüssel nicht ableiten.

| Ziel | Benötigte Konfiguration für einen kostenfreien Einsatz |
| --- | --- |
| Groq-Chat | `GROQ_API_KEY` als Secret und `GROQ_FREE_ONLY=true` |
| Ersatzmodell bei Groq | `GROQ_FALLBACK_MODELS` mit einer kommagetrennten Auswahl aus `openai/gpt-oss-20b` und `openai/gpt-oss-120b` |
| Cerebras | `CEREBRAS_API_KEY` als Secret, `CEREBRAS_MODEL` und `CEREBRAS_FREE_ONLY=true` |
| Gemini-Chat | `GEMINI_API_KEY` als Secret, `GEMINI_MODEL` und `GEMINI_FREE_ONLY=true` |
| Allgemeine Groq-Websuche | `ENABLE_WEB=true`, `WEB_FREE_ONLY=true` und freigegebener Groq-Chat |
| Gemini-Bildanalyse | `ENABLE_IMAGE_ANALYSIS=true`, `GEMINI_API_KEY` als Secret, `GEMINI_VISION_MODEL` und `VISION_FREE_ONLY=true` |

Für anbieterübergreifende Ersatzrouten müssen `ENABLE_PROVIDER_FALLBACK=true` im Worker und die Freigabe für Ersatzanbieter in der App aktiv sein. Die Frage und der gewählte Kontext können dann an die eingerichteten Alternativen gesendet werden. Potenziell kostenpflichtige Routen benötigen zusätzlich `ENABLE_PAID_USAGE=true` im Worker und eine ausdrückliche Freigabe in der App. Ohne diese Freigaben bleiben Routen mit unbekannten Kosten gesperrt. Prüfe Modellpreise und Konto-Budgets vor der Freigabe.

HotteAI zeigt Netzwerkfehler, Zeitüberschreitungen, JSON- und Antwortfehler sowie HTTP-Fehler getrennt an. Bei vorübergehenden Fehlern versucht der Worker höchstens eine automatische Wiederholung je Route und Arbeitsschritt, insgesamt höchstens acht Upstream-Anfragen je Chat-Aufruf. Bei langen Wartezeiten nutzt er eine freigegebene Alternative, sofern vorhanden. Andernfalls zeigt er die Wartezeit an. Bekannte Wartezeiten gelten auch für Folgeaufrufe in derselben Worker-Instanz. Die Anzeige meldet verfügbare Kontingentdaten aus Anbieter-Headern. Die Erreichbarkeit der Groq-Modellliste allein sagt nichts über das verbleibende Chat-Kontingent aus.

Bei einer Unterbrechung speichert die App bereits übertragene Rechen- und Rechercheergebnisse. **Fortsetzen** kann diese Ergebnisse bis zu 24 Stunden für die ursprüngliche Anfrage wiederverwenden. Ein zufälliges Workersecret `CHECKPOINT_SECRET` hält Zwischenstände auch bei Wechsel eines API-Schlüssels gültig. Ohne dieses Secret signiert der Worker mit einem der vorhandenen Anbieter-Schlüssel.

Die optionale Web-Recherche nutzt standardmäßig Wikipedia. Wenn die eigens freigegebene allgemeine Websuche ausfällt, versucht HotteAI, vorhandene Suchergebnisse und die freigegebenen Ersatzrouten zu nutzen. Quellen und Rechercheumfang stehen im Antwortbereich.

## Rechner, Gedächtnis und Dateien

- **Rechnen** öffnet den lokalen Rechner. Für mehrere exakte Ausdrücke im Worker `!rechnen 1/3; sqrt(2); 2^10` eingeben. `!finanz` verwendet neun durch Semikolon getrennte Werte in dieser Reihenfolge: Mitarbeiter, Wochenstunden, Bruttostundenlohn, Arbeitgebernebenkosten in Prozent, abrechenbarer Anteil in Prozent, Kundenpreis je Stunde, monatliche Fixkosten, monatliche Fahrtkosten und Wochen pro Jahr. Der Worker gibt ausgeführte Berechnungen separat aus. Bei einer offenen Textaufgabe bleiben die Wahl der Formel und die Annahmen prüfbedürftig.
- **Gedächtnis** speichert manuell hinterlegte Fakten im Browser. Die optionale Übernahme früherer Gespräche sucht innerhalb desselben Projekts und übermittelt kurze relevante Auszüge. **Browserspeicher schützen** bittet den Browser, die Daten vor automatischer Bereinigung zu schützen. Browserprofil und Website-Adresse bestimmen weiterhin, wo die Daten liegen.
- Dokumente lassen sich als Textdatei, PDF mit Textschicht, DOCX oder XLSX anhängen. Die App liest DOCX-Absätze und Tabellen sowie gespeicherte Zellwerte aus bis zu zwölf XLSX-Tabellenblättern.
- Beim Senden eines Bildes im Cloud-Modus fragt die App nach Freigabe und sendet das verkleinerte Bild und die Frage an Gemini. Das Bild bleibt aus dem gespeicherten Chat und dem Backup ausgeschlossen.
- Die Antwortaktionen erzeugen `.docx` für Word und `.xlsx` aus Antworttabellen. **PDF / Drucken** öffnet die Druckansicht, in der der Browser als PDF speichern kann. PDF-Analyse verarbeitet vorhandenen Text und benötigt PDF.js. Scans ohne Textschicht benötigen OCR.

## Automatisierte Tests

Führe die Worker- und Browser-Tests aus dem Projektordner aus. Sie simulieren Anbieter und verwenden keine echten Zugangsschlüssel.

```sh
node --test --test-isolation=none tests/*.test.mjs
python3 tests/browser.py
```

Der Browser-Test benötigt Python mit Playwright und Chromium. Für eine lokale Vorschau der Oberfläche genügt `python3 -m http.server 3000`.
