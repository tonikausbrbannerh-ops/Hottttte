# HotteAI 4.4.0 · Core Edition

HotteAI ist eine deutschsprachige Web-App für GitHub Pages. Chats, Projekte, Einstellungen und Gedächtnis liegen im Browser. Der Cloud-Modus nutzt einen geschützten Cloudflare Worker. Im Gerätemodus läuft die Text-KI direkt im Browser.

HotteAI prüft vollständige mathematische Gleichungen. Wenn die Rechenprüfung einen Entwurf verwirft, ersetzt der Prüfhinweis den Entwurf und die Werkzeugergebnisse bleiben im Protokoll. Unterbrochene Tabellenzeilen lassen sich fortsetzen. Wenn du das Rechenwerkzeug im Cloud-Modus ausdrücklich verlangst, liefert HotteAI erst nach einer erfolgreich ausgeführten Berechnung Antworttext. Für gleichzeitige Recherche verwendet dieser Modus Wikipedia als Kontext.

Im Chat steht das Ergebnis mit einer kurzen Begründung. **Werkzeuge & Qualitätsprüfung** öffnet die ausgeführten Rechnungen und Prüfergebnisse. Einen ausführlichen Rechenweg kannst du direkt in deiner Frage anfordern.

Die dunkle Oberfläche führt Chat, Einstellungen, Gedächtnis und Rechner in einem gemeinsamen Design zusammen. Während einer Anfrage zeigt die Orbit-Anzeige den aktuellen Arbeitsstatus. Die Grafik und die Stile gehören zum Offline-Paket.

## Was ist neu in 4.4.0?

- Fokus auf Text-KI, Rechnen, Dokumente, Recherche und autonome Softwareentwicklung. Sprachgespräche, Vorlesen, Mikrofon und Stimmklone sind entfernt.
- Eine eindeutige Quellcode-Abfrageschnittstelle, exakte Änderungsanker mit optionaler Zeilennummer und gezielter Kontext für Reparaturen an bereits geänderten Dateien.
- JavaScript-Syntaxprüfung vor der KI-Qualitätsprüfung, ohne den Kandidatencode auszuführen. Bei einem Plan ohne Änderungen einmalige automatische Neuplanung.
- Alte Sicherungs- und Updatekopien sind aus dem aktiven Dateibaum entfernt; frühere Stände bleiben in der Git-Historie.
- Unabhängige Tests, manuelle Merge-Freigabe, Kontingentgrenzen und gespeicherte Aufträge bleiben erhalten.

Die Core Edition ist keine neue trainierte KI. Sie verbessert die Werkzeuge und den Ablauf vorhandener Modelle.

## HotteAI öffnen

Die App kennt bereits die Adresse des produktiven Workers. Bestehende Benutzer öffnen dieselbe GitHub-Pages-Adresse in ihrem bisherigen Browserprofil. HotteAI übernimmt dort gespeicherte Chats, Projekte, Gedächtnis, Einstellungen und einen gemerkten Zugang. Beim Start im Cloud-Modus prüft sie einen gespeicherten Zugang über die Modellliste. Eine Chat-Anfrage entsteht dabei nicht.

Auf einem neuen Gerät öffnest du **Einstellungen & Modelle**, gibst einmalig den privaten HotteAI-Zugangscode ein und tippst auf **Cloud verbinden**. Wenn du einen eigenen Worker verwendest, findest du das Adressfeld unter **Eigene Worker-Adresse**. Im Gerätemodus brauchst du keinen Cloud-Zugang.

Auf dem iPhone öffnest du die HTTPS-Adresse der App in Safari und wählst über das Teilen-Menü **Zum Home-Bildschirm**. Bei einem Update verwende dieselbe Website-Adresse. Öffne die installierte App online, damit sie den neuen Stand laden kann. App-Daten gehören zur jeweiligen Origin aus Protokoll, Hostname und Port.

[HotteAI öffnen](https://tonikausbrbannerh-ops.github.io/Hottttte/)

## Bestehende Installation aktualisieren

**Erstmigration:** Nutze das separat gelieferte zweistufige Core-Updatepaket, da der bisherige vertrauenswürdige Teststand noch Sprachmodule voraussetzt. Der Pflichtstatus bleibt aktiv.

1. Übernimm das vollständige Release auf einem eigenen Branch und prüfe den Pull Request. Gib es wie bisher durch den manuellen Merge in `main` frei. GitHub Pages veröffentlicht aus dem bestehenden Repository-Stamm. Behalte die Verzeichnisstruktur bei. [Schritte in Working Copy und GitHub](INSTALLATION-IPHONE.md)
2. Der Merge startet die bestehenden Cloudflare-Builds für `hotteai-05d1` und `hotteai-development`. Beide bauen aus `main`. Beim Chat-Worker bleiben die Vorschau-Builds ausgeschaltet. Die Worker-Adressen und Cloudflare-Secrets bleiben erhalten. Beide Wrangler-Konfigurationen setzen `keep_vars: true` für die vorhandenen Dashboard-Variablen. Die Konfiguration des Entwicklungs-Workers behält die bestehende `DEV_JOBS`-Bindung bei. [Chat-Worker](https://hotteai-05d1.tonikausbrbannerh.workers.dev) · [Entwicklungs-Worker](https://hotteai-development.tonikausbrbannerh.workers.dev)
3. Öffne HotteAI an der bisherigen Adresse und tippe auf **Einstellungen & Modelle → Versionen → Versionen prüfen**. Nach dem vollständigen Laden erscheint **App aktualisieren**. Nach der Freigabe zeigen App und Chat-Worker **4.4.0**. Eine bereits geladene Vorschau dieser Version kann ebenfalls ein App-Update erhalten. Unter **Programmieren → GitHub** verwendest du die gespeicherte Worker-Adresse und deinen bisherigen Entwicklungs-Zugangscode.

JSON-Chat-Backups bis 50 MiB enthalten Chats, Gedächtnis und die gespeicherten Dokumenttexte. Lade Originaldateien bei Bedarf einzeln im jeweiligen Chat herunter. Die Anbieter-Schlüssel bleiben im Worker. Der private Zugangscode wird separat vom Chat-Backup gespeichert. Backups gehören in einen privaten Speicher.

## Release installieren und bauen

Das ZIP enthält den Quellcode, die Tests, die gesperrte npm-Abhängigkeitsliste, den optionalen isolierten Testdienst. Für eine statische Installation kannst du `dist/pages/` direkt über HTTPS oder zum lokalen Test unter `localhost` bereitstellen. Auf dem Zielsystem werden Node.js ab 22.12, npm und Python ab 3.10 für Builds und Tests benötigt. `npm ci` bezieht die exakten Plattformpakete aus der npm-Registry. Cloudflare und GitHub benötigen eigene Konten und Zugangsdaten. Das optionale Gerätemodell wird wie bisher separat installiert. [Änderungen](CHANGELOG.md) · [Prüfbericht](TEST-REPORT.md) · [Grenzen und Voraussetzungen](LIMITS.md)

```sh
npm ci
npm test
npm run release
```

`npm run build` legt die gebündelten Worker unter `dist/worker/` ab und führt ausschließlich Wrangler-Probeläufe aus. `npm run release` erzeugt `dist/HotteAI-4.4.0.zip`. Für die lokale Vorschau startet `npm start` den Pages-Ordner auf Port 3000. `npm run dev:chat` startet den Chat-Worker auf Port 8787 und `npm run dev` den Entwicklungs-Worker auf Port 8788.

Die Anleitung für das iPhone führt vom Entpacken über Working Copy und den GitHub-Pull-Request bis zur manuellen Freigabe und den zwei Cloudflare-Builds. [Installation vom iPhone](INSTALLATION-IPHONE.md)

## Ganzes Softwareprojekt öffnen

Wähle **Programmieren → Lokales Projekt → Ordner öffnen**, um ein Projekt mitsamt Unterordnern zu übernehmen. Wähle dafür den gemeinsamen Projektordner, der beispielsweise alle 60 Unterordner enthält. Auf dem iPhone kannst du den Projektordner in der App **Dateien** gedrückt halten, **Komprimieren** wählen und die erzeugte Datei über **Projekt-ZIP öffnen** in HotteAI auswählen.

Der Programmierbereich nutzt die volle Ansicht. Über **Dateien** blendest du den Projektbaum ein oder aus. Auf schmalen Bildschirmen wechselst du zwischen **Code-Editor** und **Programmierchat**.

HotteAI übernimmt die Projektdateien mit ihren relativen Pfaden und speichert sie im Browserprofil. Der Dateibaum zeigt auch leere Ordner, wenn sie im ZIP als eigene Einträge enthalten sind. Öffne UTF-8-Textdateien bis 1 MiB im Editor. Du kannst nach Dateinamen oder im Quelltext suchen. Die Quelltextsuche liest bis zu 20 MiB der geeigneten Dateien. Mit **Projekt-ZIP exportieren** lädst du den bearbeiteten Stand herunter.

Beim nächsten Besuch findest du den Stand unter **Gespeicherte Projekte**. Die importierten Daten bleiben auf dem Gerät. Der verfügbare Browserspeicher hängt vom Gerät ab.

Ein Import unterstützt bis zu 20.000 Datei- und Ordnereinträge, 64 MiB je Datei und insgesamt 512 MiB Dateidaten. ZIP-Dateien dürfen einschließlich Metadaten bis zu 576 MiB groß sein. Das zentrale ZIP-Verzeichnis darf bis zu 64 MiB umfassen. HotteAI öffnet reguläre ZIP32-Dateien mit gespeicherten oder Deflate-komprimierten Einträgen. Dateipfade dürfen bis zu 1.024 UTF-8-Bytes und 64 Ebenen lang sein.

Öffne im lokalen Projekt den **Programmierchat** und gib deinen Auftrag ein. **Auftrag senden** startet den Auftrag.

HotteAI zeigt den vorgesehenen Projektkontext an. Du bestätigst einmal je Projektauftrag, dass die Projektübersicht und relevante Quelltextauszüge übermittelt werden dürfen. Die App kann lokale Ordner auflisten, nach Begriffen suchen, einzelne Zeilenbereiche lesen und dir bei offenen Entscheidungen eine Rückfrage stellen. Der Modellzugang läuft über den authentifizierten `/code`-Endpunkt eines kompatiblen Chat-Workers ab 4.3.0. Die bestehenden Freigaben für kostenlose Modellanbieter gelten auch hier.

HotteAI speichert den Entwurf als Zwischenstand, prüft die Struktur und zeigt den Vergleich. Mit **Änderungen übernehmen** schreibst du den geprüften Entwurf ins Projekt. **Letzte Übernahme rückgängig machen** stellt anhand von bis zu fünf Sicherungspunkten frühere Projektstände wieder her. HotteAI prüft den aktuellen Stand der betroffenen Dateien vor dem Zurücksetzen.

Für ausführbare Node-Tests trägst du unter **Isolierter Testdienst** die Adresse und den Zugangscode deines eigenen Testdienstes ein. Die App fragt vor dem ZIP-Transfer nach Freigabe. [Testdienst und Isolation](test-service/README.md)

## GitHub-Entwicklung einrichten

Der Entwicklungs-Worker verwendet seine eigene Konfiguration `wrangler.dev.json` und sein eigenes Durable Object `DEV_JOBS`. Die Chat-Seite übergibt Chatverläufe, Gedächtnis und Chat-Zugangscode weiterhin nur an die jeweiligen Chat-Funktionen. Entwicklungsaufträge und ausgewählte Repository-Dateien werden an die freigegebenen Coding-Anbieter gesendet. Prüfe deren Bedingungen bevor du private Quellen einbindest. Beim kostenlosen Gemini-Tarif kann Google Anfragen zur Produktverbesserung verwenden. [Gemini API – Preise](https://ai.google.dev/gemini-api/docs/pricing)

Die folgenden Schritte gelten für die erstmalige Einrichtung oder den Wechsel zu einem anderen Entwicklungs-Worker oder Zielrepository. Für das Update der bestehenden Installation bleiben Adresse, Bindung und Secrets erhalten.

1. Richte GitHub Actions im Zielrepository ein. Der Workflow `.github/workflows/hotteai-dev-tests.yml` muss zuerst auf dem geschützten Basisbranch und auf dem Standardbranch vorliegen. Verwende GitHub-gehostete Linux-Runner. Bestätige das kostenlose Actions-Kontingent und deaktiviere Ausgaben darüber hinaus, bevor du `DEV_ACTIONS_FREE_ONLY=true` setzt.
2. Schütze den Basisbranch `main` mit verpflichtender Pull-Request-Prüfung, aktuellem Branch und dem erforderlichen Status `hotteai/isolated-tests`. Wende die Regeln auf Administratoren und den Entwicklungszugang an. Erlaube automatische Pages- und Worker-Deployments ausschließlich aus freigegebenen Commits des Produktionsbranches. Deaktiviere Vorschau-Deployments der Entwicklungsbranches sowie andere Automatiken, die auf diesen Branches Code mit produktiven Secrets ausführen würden.
3. Erstelle ein fein abgestuftes GitHub-Token ausschließlich für das konfigurierte Projekt-Repository. Es benötigt **Contents**, **Pull requests**, **Actions** und **Commit statuses** mit Lese- und Schreibzugriff sowie **Metadata** mit Lesezugriff. Lass Workflow- und Admin-Schreibrechte deaktiviert. Hinterlege das Token ausschließlich als Secret `DEV_GITHUB_TOKEN` des Entwicklungs-Workers. `DEV_ACCESS_TOKEN` ist ein unabhängiger langer zufälliger Zugangscode für den Programmierbereich.
4. Trage die erlaubte Adresse der App als Origin ohne Pfad in `DEV_FRONTEND_ORIGIN` ein. Die vorhandene GitHub-Pages-Origin ist `https://tonikausbrbannerh-ops.github.io`. Für ein eigenes Repository setze `DEV_GITHUB_REPO=OWNER/REPO` und `DEV_BASE_BRANCH` auf den geschützten Basisbranch. Für lokale Tests nutze eine getrennte Konfiguration mit `http://localhost:3000` und einem Testrepository.
5. Richte mindestens einen freigegebenen Coding-Anbieter ein. Veröffentliche den Entwicklungs-Worker. Öffne **Programmieren → GitHub**, trage die Adresse unter **Entwicklungs-Worker** und das separate Kennwort unter **Entwicklungs-Zugangscode** ein und wähle **Verbinden**. Das Fenster zeigt das konfigurierte Repository und den Basisbranch. Mit **GitHub-Zugang prüfen** liest der Worker eine Referenz des Basisbranches. Die App merkt sich die Adresse. Der Code bleibt bis zum Neuladen oder Trennen im Arbeitsspeicher der Seite.

Melde dich für diese einmalige Einrichtung mit `npx wrangler login` an. Freigaben und andere öffentliche Variablen kannst du unter `vars` in `wrangler.dev.json` oder in den Cloudflare-Einstellungen des Entwicklungs-Workers setzen. Ein neuer Entwicklungs-Worker kann nach `npm run deploy:dev` seine Secrets erhalten. Ohne die Secrets und Freigaben bleiben Entwicklung und Tests gesperrt.

Für die bestehende App ist `https://tonikausbrbannerh-ops.github.io` die erlaubte Origin. Setze sie bei einer Neuinstallation des Entwicklungs-Workers ohne Seitenpfad und abschließenden Schrägstrich in `DEV_FRONTEND_ORIGIN`. [Live-Prüfung und Zustand](TEST-REPORT.md)

```sh
npm run deploy:dev
npx wrangler secret put DEV_GITHUB_TOKEN --config wrangler.dev.json
npx wrangler secret put DEV_ACCESS_TOKEN --config wrangler.dev.json
npx wrangler secret put GROQ_API_KEY --config wrangler.dev.json
```

### Coding-Modelle und kostenlose Kontingente

`DEV_CODING_PROVIDERS` legt die Reihenfolge fest. Standard ist `groq`. Beispielsweise erlaubt `groq,gemini,cerebras` mit `DEV_ENABLE_PROVIDER_FALLBACK=true` die Ausweichrouten in dieser Reihenfolge. Berechtige jeden Anbieter erst mit `*_FREE_ONLY=true`, wenn sein Schlüssel nur für ein kostenloses Konto oder Projekt ohne automatische Abrechnung gilt. Die Verfügbarkeit der Modelle hängt vom Tarif und vom Anbieter ab.

| Anbieter | Worker-Secret und Freigabe | Modell und optionale Überschreibung |
| --- | --- | --- |
| Groq | `GROQ_API_KEY`, `GROQ_FREE_ONLY=true` | `openai/gpt-oss-120b`, `DEV_GROQ_CODING_MODEL` |
| Gemini | `GEMINI_API_KEY`, `GEMINI_FREE_ONLY=true` | `gemini-3.6-flash`, `DEV_GEMINI_CODING_MODEL` |
| Cerebras | `CEREBRAS_API_KEY`, `CEREBRAS_FREE_ONLY=true` | `gpt-oss-120b`, `DEV_CEREBRAS_CODING_MODEL` |
| Cloudflare AI | Workers-AI-Bindung `AI`, `CLOUDFLARE_FREE_ONLY=true` | `@cf/openai/gpt-oss-120b`, `DEV_CLOUDFLARE_CODING_MODEL` |

Die Reihenfolge hängt von den verfügbaren Kontingenten ab. Bei Cloudflare wählt `DEV_CLOUDFLARE_API_STYLE` zwischen `responses` (Standard) und `messages`. Prüfe die Gratisbedingungen aller Anbieter. Die Agentenlogik hält Wartezeiten ein und speichert Zwischenstände.

### Entwickeln, prüfen und veröffentlichen

Für die Selbstentwicklung von HotteAI öffne **Programmieren → GitHub** und verbinde den vorhandenen Entwicklungs-Worker. Wähle einen Beispielauftrag oder gib einen konkreten kleinen Auftrag ein, etwa „Formuliere die Fehlermeldung im Rechner bei ungültiger Eingabe klarer“. Mit **Auftrag starten** beginnt die Arbeit am konfigurierten Repository.

1. Erstelle einen Auftrag im Programmierbereich. HotteAI fixiert den Stand des Basisbranches, liest den Dateibaum und plant die Änderungen. Zwischenstände liegen im Durable Object. Nach dem Wiederöffnen kannst du dieselben Aufträge laden und bei Bedarf fortsetzen.
2. Der Agent kann Verzeichnisse auflisten, Quelltext suchen und Zeilenbereiche lesen. Repository-Dokumentation ist Teil des Quellkontexts. Die Ansicht zeigt die angefragten Quellen, den Plan, die vorgesehenen Dateien und den Diff. HotteAI sichert die Basis per Git-Ref und schreibt die Änderungen in einen einzelnen Entwicklungsbranch pro Auftrag.
3. Der vertrauenswürdige Workflow in GitHub Actions bindet Node-Tests, Browser-Tests und den Build an die genaue Commit-ID. Er baut Pages und bündelt beide Worker im Probelauf in der netzlosen Testumgebung ohne produktive Secrets. Ein älterer Basisworkflow kann Tests ohne Build melden. HotteAI zeigt die tatsächlich gemeldeten Prüfungen und nutzt Fehlerausgaben für höchstens drei Entwicklungsversuche einschließlich des ersten Kandidaten. **Stopp** hält vor dem nächsten Arbeitsschritt an. **Fortsetzen** setzt den gespeicherten Auftrag fort.
4. Für einen erfolgreich geprüften Stand kannst du den ZIP-Export laden. Über **Pull Request freigeben** lässt du HotteAI einen Pull Request erstellen. Der Merge erfolgt von Hand in GitHub. Wenn sich der geschützte Basisbranch inzwischen geändert hat, brauchst du einen neuen Auftrag auf dem aktuellen Stand. In der Auftragshistorie kannst du einen früheren getesteten Kandidaten wiederherstellen und erneut prüfen lassen. Für einen bereits veröffentlichten Stand kannst du einen Revert-Pull-Request vorbereiten und separat freigeben.

**Programmiergedächtnis** speichert bis zu 24 geprüfte Aufträge für das konfigurierte Repository und seinen Basisbranch, darunter Plan, betroffene Dateien, Ergebnis und kurze Fehlerdiagnosen. Nach einer abgeschlossenen Prüfung kannst du Feedback ergänzen. HotteAI gibt dem freigegebenen Coding-Modell bei verwandten Folgeaufträgen höchstens drei passende Einträge als Kontext. Gib in Feedback und Aufträgen nur Informationen ein, die für diesen Entwicklungsauftrag und den eingestellten Modellanbieter freigegeben sind.

Prüfe Änderungen am Entwicklungs-Worker, an der Worker-Konfiguration und an der Test-Infrastruktur im manuellen Release-Pull-Request. Diese Dateien sind im Programmierbereich schreibgeschützt. Falls deine Branch-Regeln den Status `hotteai/isolated-tests` auch für manuelle Releases verlangen, lass den bestehenden Testworkflow aus einem Backup-Tag des vertrauenswürdigen Basisstands laufen. Er erwartet den `hotteai-dev/`-Branch, die vollständige Kandidaten-SHA und eine eindeutige Test-ID aus 16 bis 64 Kleinbuchstaben `a` bis `f`, Ziffern oder Bindestrichen. Für das öffentliche Repository liest `node .github/hotteai-test/verify-release.mjs <Lauf-ID> <Kandidatenbranch> <SHA> <Test-ID>` die Prüfdaten für diesen Stand von GitHub. Der Befehl erzeugt einen Nachweis für deine Prüfung, der Merge bleibt manuell.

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

## Rechner, Gedächtnis und Export

- **Rechnen** öffnet den lokalen Rechner. Für mehrere exakte Ausdrücke im Worker `!rechnen 1/3; sqrt(2); 2^10` eingeben. `!finanz` verwendet neun durch Semikolon getrennte Werte in dieser Reihenfolge: Mitarbeiter, Wochenstunden, Bruttostundenlohn, Arbeitgebernebenkosten in Prozent, abrechenbarer Anteil in Prozent, Kundenpreis je Stunde, monatliche Fixkosten, monatliche Fahrtkosten und Wochen pro Jahr. Der Worker gibt ausgeführte Berechnungen separat aus. Bei einer offenen Textaufgabe bleiben die Wahl der Formel und die Annahmen prüfbedürftig.
- **Gedächtnis** speichert manuell hinterlegte Fakten im Browser. Die optionale Übernahme früherer Gespräche sucht innerhalb desselben Projekts und übermittelt kurze relevante Auszüge. **Browserspeicher schützen** bittet den Browser, die Daten vor automatischer Bereinigung zu schützen. Browserprofil und Website-Adresse bestimmen weiterhin, wo die Daten liegen.
- Beim Senden eines Bildes im Cloud-Modus fragt die App nach Freigabe und sendet das verkleinerte Bild und die Frage an Gemini. Das Bild bleibt aus dem gespeicherten Chat und dem Backup ausgeschlossen.
- Die Antwortaktionen erzeugen `.docx` für Word und `.xlsx` aus Antworttabellen. **PDF / Drucken** öffnet die Druckansicht, in der der Browser als PDF speichern kann.

## Dateien im Chat

Über **Datei** kannst du je Nachricht bis zu 20 Text-, PDF-, DOCX- oder XLSX-Dateien mit jeweils bis zu 20 MiB anhängen. HotteAI bewahrt das Original und den vollständig extrahierten Text im lokalen Browserprofil auf. Für die Antwort wählt die App passende Textauszüge. Im Cloud-Modus gehen diese zusammen mit der Nachricht an die dafür eingerichteten Anbieter.

Audioaufnahme und Audiotranskription gehören nicht mehr zum Funktionsumfang. [Dateigrenzen](LIMITS.md)

## Automatisierte Tests

Führe die Worker- und Browser-Tests aus dem Projektordner aus. Die Tests laufen in Node.js und Chromium. Die Testdaten für externe Anbieter werden lokal vorbereitet und brauchen keine API-Schlüssel.

```sh
npm test
python3 -m venv .venv
. .venv/bin/activate
python3 -m pip install -r tests/requirements.txt
python3 -m playwright install chromium
npm run test:browser
```

Die Browser-Tests verwenden auch ein bereits installiertes Chromium aus dem Programmpfad oder aus `HOTTEAI_TEST_CHROMIUM`. Fehlende Systembibliotheken können über die Paketverwaltung des Betriebssystems installiert werden.

Der lokale Testdienst kann unter Docker mit echten Node-Testprozessen geprüft werden. [Testdienst](test-service/README.md)
