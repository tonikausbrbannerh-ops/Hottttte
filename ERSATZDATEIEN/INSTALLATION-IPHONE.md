# HotteAI 5.0.0 vom iPhone aus veröffentlichen

Diese Anleitung beschreibt ein vollständiges Quellcode-Release. Für das separate Version-5-Update-Paket gilt dessen ANLEITUNG.txt mit Vorprüfung und Wartungsbranch.

Du bereitest den Release-Stand in Working Copy auf einem eigenen Branch vor. GitHub zeigt die Änderungen und Prüfungen im Pull Request. Du prüfst den Pull Request und erteilst die Freigabe wie bisher selbst durch den manuellen Merge in `main`. Der Merge startet die bestehenden GitHub-Pages- und Cloudflare-Builds. [HotteAI-Repository](https://github.com/tonikausbrbannerh-ops/Hottttte)

## 1. Vor dem Update sichern

- Exportiere in HotteAI ein Chat-Backup und bei Bedarf die lokalen Projekte als ZIP. Speichere benötigte Originalanhänge einzeln. Der Chat-Import sichert Dokumenttext bis zum Backup-Limit von 50 MiB.
- Notiere den aktuellen `main`-Commit und die letzten funktionierenden Deployment-IDs der beiden Cloudflare-Worker. Notiere auch die bisherigen Worker-Adressen und die Namen ihrer Konfigurationsvariablen. Zugangscodes und API-Schlüssel gehören in deinen Passwortmanager und die vorgesehenen Secret-Speicher.
- Für `Push` in Working Copy ist laut Hersteller die Pro-Freischaltung erforderlich. Verwende dein bestehendes GitHub-Konto mit Zugriff auf das Repository. [Working Copy – Push](https://workingcopy.app/manual#push-feature)

## 2. ZIP in Dateien entpacken

1. Lade `HotteAI-5.0.0.zip` auf das iPhone. Wähle im Teilen-Menü **In Dateien sichern** und speichere es unter **Auf meinem iPhone** oder **iCloud Drive**.
2. Öffne **Dateien → Durchsuchen** und tippe auf das ZIP. iOS erstellt den Ordner `HotteAI-5.0.0`. Öffne ihn und prüfe, ob darin `index.html`, `worker.js`, `wrangler.json`, `package.json` und die Projektordner liegen. [Apple – ZIP-Dateien auf dem iPhone öffnen](https://support.apple.com/en-us/102532)
3. Der Inhalt dieses Ordners ist die Repository-Struktur. `dist/pages/` ist zusätzlich die fertig gebaute Website. Im bestehenden GitHub-Repository mit Pages aus dem Stamm gehören die Dateien auf dieselbe Ebene wie die bisherige `index.html`. [Bereitstellung](README.md#bestehende-installation-aktualisieren)

## 3. Geprüften Branch in Working Copy vorbereiten

1. Öffne in Working Copy den vorhandenen Klon. Falls er fehlt, wähle in der Repository-Liste **+ → Clone repository**, melde dich im Bereich **GitHub** an und wähle `tonikausbrbannerh-ops/Hottttte`. Alternativ gib die HTTPS-Adresse `https://github.com/tonikausbrbannerh-ops/Hottttte.git` ein. [Working Copy – Klonen](https://workingcopy.app/manual#clone-catalog)
2. Öffne **Status** und prüfe deine lokalen Änderungen. Sichere unerledigte Arbeit separat. Wähle den Branch-Schalter neben dem Branchnamen, wechsle auf `main` und hole mit **Pull** den aktuellen Stand. Vergleiche den Commit mit `main` auf GitHub. [Working Copy – Branches](https://workingcopy.app/manual#branching)
3. Wenn der freigegebene Release-Commit bereits auf einem erreichbaren Remote-Branch liegt, verwende **Fetch**, öffne über den Branch-Schalter **Show all branches** und wähle diesen Commit beziehungsweise Branch. Die vollständige SHA muss mit der Release-Angabe übereinstimmen. Diese Variante übernimmt die Git-Historie und sämtliche versionierten Pfade direkt.
4. Wenn du das Update aus dem ZIP aufsetzt, erstelle von deinem aktualisierten `main` über die Branch-Liste und **+** einen eigenen Branch wie `hotteai-dev/release-4-3-2`. Das Präfix passt zur Namensprüfung des GitHub-Testworkflows. Wechsle auf diesen Branch, bevor du Dateien übernimmst.

### Alle Dateien aus dem ZIP auf einmal übernehmen

1. Aktiviere in **Dateien → Durchsuchen → Mehr → Bearbeiten** den Speicherort **Working Copy**. Kopiere den vollständigen entpackten Ordner `HotteAI-5.0.0` dort hinein. Working Copy importiert ihn als eigenes temporäres Repository. Verwende dieses Repository als Quelle für Dateien und den in Schritt 3 vorbereiteten Branch des Originalklons als Ziel. [Working Copy – Ordnerimport und iOS-Dateien](https://workingcopy.app/manual#accessing-files)
2. Erstelle in der App **Kurzbefehle** einen neuen Kurzbefehl. Füge aus **Apps → Working Copy** die Aktion **Get Repository Files** hinzu. Wähle als Repository das temporäre `HotteAI-5.0.0` und als **Path** `/`. Füge **Mit jedem wiederholen** hinzu. Ermittle darin über **Details of Repository Files** den Wert **Path in Repository** der jeweiligen Datei. [Working Copy – Kurzbefehle](https://workingcopy.app/manual#shortcuts)
3. Füge im wiederholten Block **Write Repository File** hinzu. Wähle das Wiederholungsobjekt als Datei, den ursprünglichen HotteAI-Klon als Ziel und **Path in Repository** als Zielpfad. Unter **Show More** aktiviere das Überschreiben bereits vorhandener gleichnamiger Dateien. Eine **Wenn**-Bedingung überspringt Pfade, die mit `dist/` oder `/dist/` beginnen. Führe den Kurzbefehl mit aktivem Release-Branch aus. **Commit** und **Push** erledigst du anschließend im Statusfenster nach Sichtprüfung.
4. Du kannst dieselben Dateien auch über **Dateien** oder die Kopierfunktionen in Working Copy einzeln mit ihren relativen Pfaden übernehmen. Wenn die Dateiansicht Pfade mit einem führenden Punkt ausblendet, verwende den vollständigen Ordnerimport und prüfe die folgenden Einträge im Repository-Status. Bei fehlenden Einträgen verwende einen vollständigen Release-Commit, bevor du veröffentlichst. [Working Copy – Dateien kopieren](https://workingcopy.app/manual#accessing-files)

### Pfade vor dem Commit prüfen

| Pfad | Inhalt |
| --- | --- |
| Repository-Stamm | `index.html`, `manifest.webmanifest`, `sw.js`, `math.js`, `version.js`, `voice-profile-store.js`, `worker.js`, `voice-heygen.js`, `voice-groq.js`, `dev-worker.js`, `wrangler.json`, `wrangler.dev.json`, `package.json`, `package-lock.json`, `.gitignore` |
| `.github/` | `workflows/hotteai-dev-tests.yml` sowie die Dateien unter `hotteai-test/` |
| `speech-samples/` | `thorsten.mp3`, `mls.mp3`, `README.md` |
| `dev/`, `tests/`, `scripts/` | Entwicklungs-Worker-Module, Tests und `scripts/release.py` |
| `voice-service/`, `test-service/` | Code und Einrichtungsanleitungen der optionalen Dienste |

Die Git-Pfade beginnen direkt im Repository-Stamm, auch wenn sie in Dateien zuerst unter `HotteAI-5.0.0` liegen. `dist/` und installierte Abhängigkeiten sind lokale Bauartefakte. Die Git-Historie liegt im bestehenden Klon.

Ein älterer Upload kann neun überzählige Kopien im Stamm enthalten. Beim ZIP-Overlay entferne dort nur diese alten Einträge, sofern vorhanden. Die zugehörigen Versionen unter `dev/` und `tests/` gehören zum Release.

```text
agent.js
browser.py
checkpoint.test.mjs
github.js
jobs.js
local-model.test.mjs
models.js
project.js
worker.test.mjs
```

Öffne **Status → Changes**, prüfe neue und geänderte Dateien sowie die erwarteten Löschungen und vergewissere dich anhand der aktiven Branch-Anzeige, dass du auf `hotteai-dev/release-4-3-2` arbeitest. Wähle **Commit**, erstelle den Release-Commit und verwende anschließend **Push** für diesen Branch. Öffne auf GitHub den Branch und vergleiche seine vollständige Commit-SHA mit dem Commit in Working Copy. [Working Copy – Commit und Push](https://workingcopy.app/manual#committing-changes)

## 4. GitHub prüfen und manuell freigeben

1. Öffne in Safari das Repository und wähle **Pull requests → New pull request**. Setze **base** auf `main` und **compare** auf deinen vorbereiteten Release-Branch. Alternativ öffne in Working Copy die vollständige Branch-Liste und wähle **PR**. [Working Copy – Pull Requests](https://workingcopy.app/manual#pull-requests)
2. Prüfe **Files changed**, die vollständige SHA des Kandidaten und den Prüfbericht. Prüfe die für den Pull Request angezeigten Statuschecks. Ein isolierter Test zu einem automatisierten Entwicklungsauftrag gehört immer zur exakten Kandidaten-SHA. Für diese Aufträge beschreibt die Einrichtung den erforderlichen Status `hotteai/isolated-tests`. [Prüfbericht](TEST-REPORT.md) · [GitHub-Entwicklung und Tests](README.md#github-entwicklung-einrichten)
3. Unter **Settings → Pages → Build and deployment** steht die vorhandene Veröffentlichungsquelle. Für diese Installation ist der Stamm von `main` vorgesehen. Die folgende Übersicht hilft bei der Einrichtung eines weiteren Standorts. [GitHub – Pages-Veröffentlichungsquelle](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site)

| Einstellung | Verwendung |
| --- | --- |
| **Deploy from a branch** | Für die vorhandene Stammstruktur `main` und `/(root)` wählen. Die Dateien unter `speech-samples/` bleiben an ihrem Pfad. |
| **GitHub Actions** | Den bestehenden Pages-Workflow prüfen oder einen eigenen Pages-Workflow einrichten. Er baut aus dem freigegebenen Branch mit `python3 scripts/release.py pages` und verwendet `dist/pages/` als Pages-Artefakt. Der Workflow für isolierte Entwicklungstests erfüllt eine andere Aufgabe. |

4. Wenn deine Prüfung abgeschlossen ist, merge den Pull Request manuell in `main`. Notiere den Commit, der danach an der Spitze von `main` steht. Ein Merge-Commit kann eine andere SHA als der geprüfte Kandidaten-Commit haben. Unter **Actions** prüfst du den Pages-Deploy dieses neuen `main`-Stands. [GitHub – Eigener Pages-Workflow](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages)

## 5. Die bestehenden Cloudflare-Builds prüfen

1. Öffne das Cloudflare-Dashboard in Safari und wähle **Workers & Pages**. Öffne nacheinander `hotteai-05d1` und `hotteai-development`. Beide sind bereits mit dem Repository verbunden und bauen aus `main`. Beim Chat-Worker bleiben Vorschau-Builds ausgeschaltet. [Chat-Worker](https://hotteai-05d1.tonikausbrbannerh.workers.dev) · [Entwicklungs-Worker](https://hotteai-development.tonikausbrbannerh.workers.dev)
2. Prüfe bei beiden Workern den Git-Commit in der Build-Historie. Der erfolgreiche Produktionsbuild soll dem Commit an der Spitze von `main` entsprechen. Bei einer Wiederherstellung benötigst du die notierten freigegebenen Deployments und den zugehörigen Pages-Stand. [Cloudflare – Rollback](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/)
3. Verwende die bestehenden Worker-Namen, Bindings und Zugangsdaten weiter. Beide Konfigurationen verwenden `keep_vars: true` für die Dashboard-Variablen. Der Entwicklungs-Worker behält seine `DEV_JOBS`-Bindung mit den bisherigen Aufträgen. Der Chat-Worker übernimmt die vorhandenen **Production**-Einträge für HeyGen.

### Git-Builds bei einer Neuinstallation einrichten

Verbinde den jeweiligen Worker unter **Settings → Builds → Git Repository → Manage** mit GitHub. Setze den **Root directory** auf die Repository-Wurzel, den Produktionsbranch in **Branch control** auf `main` und lasse **Enable Preview Builds** ausgeschaltet. Trage den zum Worker passenden **Deploy command** ein. Der Worker-Name in der Wrangler-Datei muss zur Zielinstanz passen. Die Git-Verbindung kann einen Build auslösen. [Cloudflare – Git-Verbindung](https://developers.cloudflare.com/workers/ci-cd/builds/git-integration/) · [Build-Konfiguration](https://developers.cloudflare.com/workers/ci-cd/builds/configuration/) · [Branch-Konfiguration](https://developers.cloudflare.com/workers/ci-cd/builds/build-branches/)

| Worker | Deploy command | Laufzeitkonfiguration |
| --- | --- | --- |
| Chat | `npx wrangler deploy --config wrangler.json` | `APP_TOKEN`, Anbieter-Secrets, `CHECKPOINT_SECRET` und Kostenfreigaben |
| Entwicklung | `npx wrangler deploy --config wrangler.dev.json` | `DEV_ACCESS_TOKEN`, `DEV_GITHUB_TOKEN`, `DEV_JOBS`-Bindung, `DEV_GITHUB_REPO`, `DEV_BASE_BRANCH` und die Gratis-Freigaben |

Lege die Zugangsdaten unter **Settings → Variables and Secrets** als Secrets an. Für den Entwicklungs-Worker setze `DEV_FRONTEND_ORIGIN` auf die gemeinsame App-Origin aus Protokoll und Host. Hier ist das `https://tonikausbrbannerh-ops.github.io`. Der Chat-Worker dieses Repositorys verwendet dieselbe erlaubte Origin im Quellcode. [Cloudflare – Variablen und Secrets](https://developers.cloudflare.com/workers/configuration/secrets/) · [GitHub-Entwicklung](README.md#github-entwicklung-einrichten)

## 6. App auf dem iPhone aktualisieren und prüfen

1. Öffne die bestehende Produktionsadresse in Safari oder über das bereits installierte Symbol. Verwende dieselbe Origin und dasselbe Browserprofil für deine lokalen Daten. Für eine neue Installation wähle über das Safari-Teilen-Menü **Zum Home-Bildschirm**. [HotteAI öffnen](https://tonikausbrbannerh-ops.github.io/Hottttte/)
2. Öffne **Einstellungen & Modelle → Versionen → Versionen prüfen**. Wenn **App aktualisieren** angezeigt wird, tippe darauf. Eine ältere installierte Version kann zunächst einmaliges erneutes Öffnen benötigen, damit die neuen Update-Steuerungen erscheinen. Der App-Stand und der Chat-Worker zeigen nach der vollständigen Veröffentlichung jeweils **5.0.0**.
3. Prüfe die vorhandene Verbindung mit dem bisherigen privaten Chat-Zugangscode und öffne einen vorhandenen Chat. Öffne danach **Programmieren → GitHub** und verwende deine bisherige Entwicklungs-Worker-Adresse und den getrennten Entwicklungs-Zugangscode. Prüfe den Repository-Zugang, bevor du einen Auftrag startest.

## 7. HeyGen – Hotte und eigene Stimme verwenden

1. Wähle **HeyGen – Hotte** unter **Einstellungen & Modelle → Vorlesen → Antwortstimme** oder direkt unter **Sprachgespräch → Stimme für Antworten → Antwortstimme**. Der vorhandene Chat-Zugang genügt für den bestehenden Worker. Die vorhandenen HeyGen-Einträge in **Production** verwendet der Worker automatisch. [Einrichtung für einen neuen Worker](README.md#direkte-sprachdienste-bei-einer-neuinstallation-konfigurieren)
2. Die App prüft die Stimme automatisch. Bei Turbo Free zeigt sie **HeyGen – Hotte eingerichtet**, **Turbo Free** und **Restkontingent unbekannt** an. Öffne bei Bedarf **Antwortstimme einstellen**, bestätige die HeyGen-Freigabe und tippe auf **Stimme testen**. Die Hörprobe zählt als Sprachgenerierung. [Kontingente](LIMITS.md#sprachgespräch)
3. Für ein Gespräch aktiviere zusätzlich die Groq-Spracherkennung. Sie nutzt das `GROQ_API_KEY`-Secret des Chat-Workers mit `GROQ_FREE_ONLY=true` für ein bestätigtes Gratiskonto. Tippe auf **Gespräch starten** und erlaube Safari den Mikrofonzugriff.
4. Zum lokalen Aufnehmen oder Importieren öffne **Eigene Stimme**. Bestätige deine Einwilligung und tippe auf **Stimmprobe aufnehmen**. Über **Aufnahme stoppen und speichern** behältst du die Aufnahme auf dem Gerät. Über **Audiodatei auswählen** kannst du eine Datei aus **Dateien** auswählen. **Stimmprobe anhören** und **Lokale Stimmprobe löschen** findest du direkt unter dem Entwurf.

## 8. Optionale Dienste auf einem Rechner einrichten

Der private Sprachdienst und der Docker-Testdienst laufen als getrennte Prozesse auf einem dafür eingerichteten Rechner. Für Zugriff vom iPhone stelle den jeweiligen Dienst über eine erlaubte HTTPS-Adresse bereit. Die `APP_TOKEN`- und `DEV_ACCESS_TOKEN`-Zugänge der App bleiben von diesen Dienst-Zugangscodes getrennt.

- **Privater Sprachdienst** verwendet auf dem Dienstrechner Python, FFmpeg und separat installierte Modellgewichte für Faster Whisper und Chatterbox. Dort liegen auch deine ausdrücklich freigegebenen Stimmreferenzen. Eine HeyGen-Option für diesen Weg richtest du am privaten Dienst ein. [Sprachdienst](voice-service/README.md)
- **Isolierte Node-Tests** verwenden den separaten Testdienst mit Docker. Trage seine Adresse und seinen Zugriffscode nur im lokalen Programmierbereich ein. [Testdienst](test-service/README.md)
