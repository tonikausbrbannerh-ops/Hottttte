# HotteAI 3.1.4

HotteAI ist eine deutschsprachige Web-App für GitHub Pages. Die Oberfläche speichert Chats, Projekte, Einstellungen und Gedächtnis im Browser. Ein geschützter Cloudflare Worker verarbeitet KI-Anfragen. Standardmäßig nutzt er Groq mit GPT-OSS 20B und 120B. Auf dem Gerät werden keine Sprachmodelle installiert.

## Bestehende Installation aktualisieren

1. Die Dateien `index.html`, `sw.js`, `manifest.webmanifest` und `icon.png` im Stammverzeichnis der GitHub-Pages-Website bereitstellen. Für dieses Update ändern sich an der Oberfläche `index.html` und `sw.js`.
2. Für Rechnerkorrekturen und die Auswahl von Ersatzanbietern `worker.js` separat im **bestehenden** Cloudflare Worker bereitstellen. Die vorhandenen Secrets `APP_TOKEN` und `GROQ_API_KEY` weiterverwenden. `wrangler.json` zeigt den bestehenden Worker-Namen. `ORIGIN` in `worker.js` muss genau dem Ursprung der Pages-Website entsprechen, ohne Repository-Pfad.
3. Die App auf derselben HTTPS-Adresse und im selben Browserprofil öffnen. Dadurch greifen die bisherigen Chats, Einstellungen und gespeicherten Zugangsdaten weiterhin. Unter **Einstellungen & Modelle** lassen sich Adresse und `APP_TOKEN` bei Bedarf prüfen. Der API-Schlüssel des Modellanbieters wird nur im Worker hinterlegt.

Der Service Worker lädt die neue Oberfläche online und hält danach die App-Oberfläche offline bereit. Cloud-Antworten und Recherche benötigen eine Internetverbindung. Das Chat-Backup enthält Chats und Gedächtnis, jedoch keine Anbieter-Schlüssel oder gespeicherten Zugangscodes. Der Import fügt Einträge hinzu. Backups gehören in einen privaten Speicher, außerhalb des öffentlichen Repositorys.

## Ersatzanbieter und Recherche

Groq bleibt der Standard. Bei Anbieterausfällen oder Kontingentgrenzen kann HotteAI zu Cerebras oder Gemini wechseln, sobald beide Seiten die Weiterleitung freigegeben haben:

- Im Worker `ENABLE_PROVIDER_FALLBACK=true` setzen. Pro Anbieter den API-Schlüssel als Secret und das Modell als Variable hinterlegen. Cerebras verwendet `CEREBRAS_API_KEY` und `CEREBRAS_MODEL`, Gemini `GEMINI_API_KEY` und `GEMINI_MODEL`.
- In der App unter **Einstellungen & Modelle** die Option für Ersatzanbieter aktivieren. Dann darf der Worker die Frage und ihren ausgewählten Kontext an konfigurierte Ersatzanbieter senden.

Ein Anbieterwechsel ist nur möglich, solange ein konfigurierter Schlüssel mit verfügbarem Kontingent auf das gewählte Modell zugreifen kann. Prüfe in den jeweiligen Anbieter-Konten, welche Modelle zum kostenlosen Kontingent gehören und ob kostenpflichtige Nutzung aktiviert ist.

Die optionale Web-Recherche nutzt standardmäßig die deutschsprachige Wikipedia und zeigt die im Recherchelauf gelieferten Links. Beim Setzen von `ENABLE_WEB=true` versucht der Worker die allgemeine Groq-Suche. Wenn diese ausfällt, fällt die Recherche auf Wikipedia zurück und gibt den verwendeten Umfang an. Quellenlinks und der verwendete Rechercheumfang stehen im Antwortbereich.

## Rechner, Gedächtnis und Dateien

- **Rechnen** öffnet den lokalen Rechner. Für mehrere exakte Ausdrücke im Worker `!rechnen 1/3; sqrt(2); 2^10` eingeben. `!finanz` verwendet neun durch Semikolon getrennte Werte in dieser Reihenfolge: Mitarbeiter, Wochenstunden, Bruttostundenlohn, Arbeitgebernebenkosten in Prozent, abrechenbarer Anteil in Prozent, Kundenpreis je Stunde, monatliche Fixkosten, monatliche Fahrtkosten und Wochen pro Jahr. Der Worker gibt ausgeführte Berechnungen separat aus. Bei einer offenen Textaufgabe bleiben die Wahl der Formel und die Annahmen prüfbedürftig.
- **Gedächtnis** speichert manuell hinterlegte Fakten im Browser. Die optionale Übernahme früherer Gespräche sucht innerhalb desselben Projekts und übermittelt kurze relevante Auszüge. **Browserspeicher schützen** bittet den Browser, die Daten vor automatischer Bereinigung zu schützen. Browserprofil und Website-Adresse bestimmen weiterhin, wo die Daten liegen.
- Dokumente lassen sich als Textdatei, PDF mit Textschicht, DOCX oder XLSX anhängen. Die App liest DOCX-Absätze und Tabellen sowie gespeicherte Zellwerte aus bis zu zwölf XLSX-Tabellenblättern.
- Für die optionale Bildanalyse im Worker `ENABLE_IMAGE_ANALYSIS=true`, das Secret `GEMINI_API_KEY` und die Variable `GEMINI_VISION_MODEL` setzen. Beim Senden eines Bildes fragt die App nach Freigabe und sendet nur das verkleinerte Bild und die Frage an Gemini. Das Bild bleibt aus dem gespeicherten Chat und dem Backup ausgeschlossen.
- Die Antwortaktionen erzeugen `.docx` für Word und `.xlsx` aus Antworttabellen. **PDF / Drucken** öffnet die Druckansicht, in der der Browser als PDF speichern kann. PDF-Analyse verarbeitet vorhandenen Text und benötigt PDF.js. Scans ohne Textschicht benötigen OCR.

## Lokale Prüfung

Die Oberfläche kann ohne KI-Zugang über einen lokalen HTTP-Server geöffnet werden, beispielsweise mit `python3 -m http.server 3000 --bind 127.0.0.1`. Die Browsertests verwenden einen simulierten Worker und eigene Testdaten. Mit Python und Playwright/Chromium: `python tests/browser.py`. Mit Node.js 22 oder neuer: `node --test tests/*.test.mjs`. Für die Dokumenttests braucht Python zusätzlich `pypdf`: `python tests/documents.py`. Der Zusatz `--pdf-import` prüft auch den Abruf von PDF.js und den PDF-Import.
