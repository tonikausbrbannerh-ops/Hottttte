# HotteAI 1.0 – eigene kostenlose KI

HotteAI ist eine deutschsprachige Web-App (PWA) mit lokaler KI-Inferenz. Sie ist unabhängig von ChatGPT und verwendet keine OpenAI-API. Es gibt keinen eingebauten kostenpflichtigen KI-Dienst. Der Quellcode enthält keine persönlichen Daten. Das Modell ist nicht im ZIP enthalten; es wird bei der ersten Einrichtung aus dem Netz geladen.

## Start auf dem iPhone

Die Dateien müssen als Webseite über HTTPS bereitgestellt werden. Das Öffnen in der iOS-Dateien-Vorschau reicht für WebGPU nicht aus. Eine kostenlose Möglichkeit ist GitHub Pages:

1. ZIP entpacken. Kostenloses GitHub-Konto unter https://github.com erstellen oder anmelden.
2. Neues öffentliches Repository (z. B. `hotteai`) anlegen.
3. Die Dateien `index.html`, `manifest.webmanifest`, `sw.js` und `icon.png` in die oberste Ebene des Repositorys hochladen (nicht den übergeordneten Ordner), anschließend Commit bestätigen.
4. Settings → Pages → Build and deployment → Deploy from a branch → `main`, `/(root)` → Save. Die dort angezeigte HTTPS-Adresse in Safari öffnen. Anleitung: https://docs.github.com/en/pages/getting-started-with-github-pages/creating-a-github-pages-site
5. In Safari über Teilen → Zum Home-Bildschirm die App hinzufügen. Erst von dort aus öffnen und im Menü Einstellungen & Modelle ein Modell laden. Je nach iOS-Version sind die Bezeichnungen leicht unterschiedlich.
6. Starte mit „Einstieg“; bei GPU- oder Speicherfehlern „Mini“ wählen. Wenn das stabil läuft, „Mobil“ oder „Stark“ ausprobieren. Für den ersten Download WLAN und ausreichend freien Speicher nutzen. Das Modell muss nach Schließen der App eventuell erneut initialisiert werden; WebLLM kann Modelldateien im Browser zwischenspeichern.

Die GitHub-Webseite und der Quellcode sind öffentlich; die Chats und Gedächtniseinträge werden dagegen in deinem lokalen Browserprofil gespeichert. Lade niemals dein Chat-Backup in das öffentliche Repository hoch. Du kannst auch einen anderen vertrauenswürdigen HTTPS-Host verwenden.

## Start auf einem modernen PC (optional)

Mit installiertem Python 3 im entpackten Ordner `python -m http.server 8000 --bind 127.0.0.1` ausführen und `http://localhost:8000` in einem aktuellen WebGPU-fähigen Browser öffnen. Ein alter Windows-7-PC mit 4 GB RAM ist für größere lokale Modelle nicht empfehlenswert. Die Nutzung im Browser auf einem iPhone erfordert HTTPS und einen kompatiblen WebGPU-Adapter. Safari unterstützt WebGPU seit Version 26.0.

## Was enthalten ist

- Fünf Modellgrößen, echte lokale Inferenz über WebLLM 0.2.89, gestreamte Antworten, Stoppen, erneutes Generieren, alternative Gesprächszweige nach Bearbeiten einer Nachricht.
- Chatverlauf mit Suche, Projekten, Umbenennen, Löschen und Markdown-Export.
- Bearbeitbares, dauerhaftes Gedächtnis. „Merke dir: …“ speichert ausdrücklich angegebene Fakten. Relevante frühere Benutzernachrichten werden nach Stichworten ausgewählt und in den Kontext übernommen. Kein Training neuer Modellgewichte.
- Import des Hauptgesprächszweigs aus `conversations.json` aus dem ChatGPT-Datenexport (Textteile; keine Originaldateien, Bilder, Tool-Aktionen oder Nebenäste). HotteAI-JSON-Backup für Chats und Gedächtnis (Import fügt hinzu, statt zu überschreiben; Einstellungen bleiben bestehen).
- Text- und PDF-Anhänge. Bis zu drei Dateien; die Analyse nutzt nur die ersten insgesamt ca. 3.500 Zeichen der Anhänge. PDF.js liest vorhandenen PDF-Text, keine OCR. Scans, Bilder und Office-Dateien werden nicht analysiert.
- Optionaler Wikipedia-Recherchemodus mit echten Links zu verwendeten Artikeln. Keine allgemeine Live-Websuche. Die eingegebene Suchanfrage wird an Wikipedia gesendet.
- „Denken“ ist ein ausführlicherer Antwortprompt mit größerem Ausgabelimit, kein GPT-Reasoning-Modell.
- Spracheingabe über die Browser-Spracherkennung (ggf. Tastaturdiktat nutzen), Sprachausgabe über Geräte-/Browserstimmen. Keine ChatGPT-Live-Sprachkonversation.
- Einfache Markdown-Formatierung, kopierbare Codeblöcke, Licht-/Dunkelmodus, anpassbare Persönlichkeit und Kreativität, App-Symbol und PWA-Manifest.

## Datenschutz und Grenzen

Die KI-Inferenz findet auf dem Gerät statt. Es gibt keinen eingebauten Chat-Server, keine API-Schlüssel und keine Kontopflicht in der App. Beim ersten Modellstart werden externe Bibliotheken und Gewichte geladen. Die lokale Speicherung ist nicht verschlüsselt, auf den jeweiligen Browser und die Webseitenadresse beschränkt und durch Browser-Speichergrenzen eingeschränkt (insbesondere bei großen ChatGPT-Exporten). Exportiere regelmäßig Backups. Die Oberfläche kann nach der ersten Installation offline verfügbar sein; ein vollständig offline funktionierender Kaltstart mit Modell wurde nicht garantiert. Nach dem Laden des Modells braucht reine Textinferenz normalerweise keine Online-API. Browser-Spracherkennung kann einen Online-Sprachdienst nutzen. Keine automatischen Hintergrundaufgaben, Cloud-Synchronisierung, Bildgenerierung, sichere Codeausführung oder externen App-Verbindungen.

Die Modelle haben einen begrenzten Kontext, können falsche Antworten geben und sind nicht gleichwertig mit GPT-6.2. Die VRAM-Angaben sind Schätzwerte des WebLLM-Katalogs, nicht die tatsächliche Speicherbelegung auf deinem iPhone.

## Technische Quellen

- WebLLM: https://webllm.mlc.ai/docs/user/get_started.html
- Modelle und Speicherbedarf: https://webllm.mlc.ai/models/
- Safari-WebGPU: https://webkit.org/blog/17333/webkit-features-in-safari-26-0/
- PDF.js: https://github.com/mozilla/pdf.js

## Prüfstatus

JavaScript-Syntax per Node geprüft. Die Oberfläche und Modellanbindung sind implementiert; ein vollständiger Browser-/Inferenztest war in der Erstellungsumgebung nicht möglich (Browser-Navigation blockiert). Die Ausführung auf dem iPhone und die tatsächliche Modellqualität müssen daher noch praktisch geprüft werden.
HotteAI 3.0 Cloud Edition
