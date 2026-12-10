# HotteAI 4.3.1 vom iPhone aus veröffentlichen

Du bereitest den Release-Stand in Working Copy auf einem eigenen Branch vor. GitHub zeigt die Änderungen und Prüfungen im Pull Request. Die Freigabe zur Produktion erteilst du durch den manuellen Merge in den konfigurierten Veröffentlichungsbranch. Für das bestehende Repository ist das `main`. [HotteAI-Repository](https://github.com/tonikausbrbannerh-ops/Hottttte)

## 1. Vor dem Update sichern

- Exportiere in HotteAI ein Chat-Backup und bei Bedarf die lokalen Projekte als ZIP. Speichere benötigte Originalanhänge einzeln. Der Chat-Import sichert Dokumenttext bis zum Backup-Limit von 50 MiB.
- Notiere den aktuellen `main`-Commit und die letzten funktionierenden Deployment-IDs der beiden Cloudflare-Worker. Notiere auch die bisherigen Worker-Adressen und die Namen ihrer Konfigurationsvariablen. Zugangscodes und API-Schlüssel gehören in deinen Passwortmanager und die vorgesehenen Secret-Speicher.
- Für `Push` in Working Copy ist laut Hersteller die Pro-Freischaltung erforderlich. Verwende dein bestehendes GitHub-Konto mit Zugriff auf das Repository. [Working Copy – Push](https://workingcopy.app/manual#push-feature)

## 2. ZIP in Dateien entpacken

1. Lade `HotteAI-4.3.1.zip` auf das iPhone. Wähle im Teilen-Menü **In Dateien sichern** und speichere es unter **Auf meinem iPhone** oder **iCloud Drive**.
2. Öffne **Dateien → Durchsuchen** und tippe auf das ZIP. iOS erstellt den Ordner `HotteAI-4.3.1`. Öffne ihn und prüfe, ob darin `index.html`, `worker.js`, `wrangler.json`, `package.json` und die Projektordner liegen. [Apple – ZIP-Dateien auf dem iPhone öffnen](https://support.apple.com/en-us/102532)
3. Der Inhalt dieses Ordners ist die Repository-Struktur. `dist/pages/` ist zusätzlich die fertig gebaute Website. Im bestehenden GitHub-Repository mit Pages aus dem Stamm gehören die Dateien auf dieselbe Ebene wie die bisherige `index.html`. [Bereitstellung](README.md#bestehende-installation-aktualisieren)

## 3. Geprüften Branch in Working Copy vorbereiten

1. Öffne in Working Copy den vorhandenen Klon. Falls er fehlt, wähle in der Repository-Liste **+ → Clone repository**, melde dich im Bereich **GitHub** an und wähle `tonikausbrbannerh-ops/Hottttte`. Alternativ gib die HTTPS-Adresse `https://github.com/tonikausbrbannerh-ops/Hottttte.git` ein. [Working Copy – Klonen](https://workingcopy.app/manual#clone-catalog)
2. Öffne **Status** und prüfe deine lokalen Änderungen. Sichere unerledigte Arbeit separat. Wähle den Branch-Schalter neben dem Branchnamen, wechsle auf `main` und hole mit **Pull** den aktuellen Stand. Vergleiche den Commit mit `main` auf GitHub. [Working Copy – Branches](https://workingcopy.app/manual#branching)
3. Wenn der freigegebene Release-Commit bereits auf einem erreichbaren Remote-Branch liegt, verwende **Fetch**, öffne über den Branch-Schalter **Show all branches** und wähle diesen Commit beziehungsweise Branch. Die vollständige SHA muss mit der Release-Angabe übereinstimmen. Diese Variante übernimmt die Git-Historie und sämtliche versionierten Pfade direkt.
4. Wenn du das Update aus dem ZIP aufsetzt, erstelle von deinem aktualisierten `main` über die Branch-Liste und **+** einen eigenen Branch wie `hotteai-dev/release-4-3-1`. Das Präfix passt zur Namensprüfung des GitHub-Testworkflows. Wechsle auf diesen Branch, bevor du Dateien übernimmst.

### Alle Dateien aus dem ZIP auf einmal übernehmen

1. Aktiviere in **Dateien → Durchsuchen → Mehr → Bearbeiten** den Speicherort **Working Copy**. Kopiere den vollständigen entpackten Ordner `HotteAI-4.3.1` dort hinein. Working Copy importiert ihn als eigenes temporäres Repository. Verwende dieses Repository als Quelle für Dateien und den in Schritt 3 vorbereiteten Branch des Originalklons als Ziel. [Working Copy – Ordnerimport und iOS-Dateien](https://workingcopy.app/manual#accessing-files)
2. Erstelle in der App **Kurzbefehle** einen neuen Kurzbefehl. Füge aus **Apps → Working Copy** die Aktion **Get Repository Files** hinzu. Wähle als Repository das temporäre `HotteAI-4.3.1` und als **Path** `/`. Füge **Mit jedem wiederholen** hinzu. Ermittle darin über **Details of Repository Files** den Wert **Path in Repository** der jeweiligen Datei. [Working Copy – Kurzbefehle](https://workingcopy.app/manual#shortcuts)
3. Füge im wiederholten Block **Write Repository File** hinzu. Wähle das Wiederholungsobjekt als Datei, den ursprünglichen HotteAI-Klon als Ziel und **Path in Repository** als Zielpfad. Unter **Show More** aktiviere das Überschreiben bereits vorhandener gleichnamiger Dateien. Eine **Wenn**-Bedingung überspringt Pfade, die mit `dist/` oder `/dist/` beginnen. Führe den Kurzbefehl mit aktivem Release-Branch aus. **Commit** und **Push** erledigst du anschließend im Statusfenster nach Sichtprüfung.
4. Du kannst dieselben Dateien auch über **Dateien** oder die Kopierfunktionen in Working Copy einzeln mit ihren relativen Pfaden übernehmen. Wenn die Dateiansicht Pfade mit einem führenden Punkt ausblendet, verwende den vollständigen Ordnerimport und prüfe die folgenden Einträge im Repository-Status. Bei fehlenden Einträgen verwende einen vollständigen Release-Commit, bevor du veröffentlichst. [Working Copy – Dateien kopieren](https://workingcopy.app/manual#accessing-files)

### Pfade vor dem Commit prüfen

| Pfad | Inhalt |
| --- | --- |
| Repository-Stamm | `index.html`, `manifest.webmanifest`, `sw.js`, `math.js`, `version.js`, `worker.js`, `dev-worker.js`, `wrangler.json`, `wrangler.dev.json`, `package.json`, `package-lock.json`, `.gitignore` |
| `.github/` | `workflows/hotteai-dev-tests.yml` sowie die Dateien unter `hotteai-test/` |
| `speech-samples/` | `thorsten.mp3`, `mls.mp3`, `README.md` |
| `dev/`, `tests/`, `scripts/` | Entwicklungs-Worker-Module, Tests und `scripts/release.py` |
| `voice-service/`, `test-service/` | Code und Einrichtungsanleitungen der optionalen Dienste |

Die Git-Pfade beginnen direkt im Repository-Stamm, auch wenn sie in Dateien zuerst unter `HotteAI-4.3.1` liegen. `dist/` und installierte Abhängigkeiten sind lokale Bauartefakte. Die Git-Historie liegt im bestehenden Klon.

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

Öffne **Status → Changes**, prüfe neue und geänderte Dateien sowie die erwarteten Löschungen und vergewissere dich anhand der aktiven Branch-Anzeige, dass du auf `hotteai-dev/release-4-3-1` arbeitest. Wähle **Commit**, erstelle den Release-Commit und verwende anschließend **Push** für diesen Branch. Öffne auf GitHub den Branch und vergleiche seine vollständige Commit-SHA mit dem Commit in Working Copy. [Working Copy – Commit und Push](https://workingcopy.app/manual#committing-changes)

## 4. GitHub prüfen und manuell freigeben

1. Öffne in Safari das Repository und wähle **Pull requests → New pull request**. Setze **base** auf `main` und **compare** auf deinen vorbereiteten Release-Branch. Alternativ öffne in Working Copy die vollständige Branch-Liste und wähle **PR**. [Working Copy – Pull Requests](https://workingcopy.app/manual#pull-requests)
2. Prüfe **Files changed**, den Kandidaten-Commit und die Statuschecks. Die isolierte Prüfung muss zum aktuellen Kandidaten-Commit gehören. Der erwartete Schutz für `main` umfasst `hotteai/isolated-tests`. Wenn der Check in den Branch-Regeln fehlt, richte ihn mit dem Repository-Administrator ein. Für einen von Hand erstellten Release-Branch muss ein freigegebener CI-Lauf den erforderlichen Status für die exakte SHA setzen. [GitHub-Entwicklung und Tests](README.md#github-entwicklung-einrichten)
3. Beim ersten Upgrade vom veröffentlichten Altstand kann ein älteres, vertrauenswürdiges Browser-Testskript den beim Öffnen vorausgewählten GitHub-Zugang erwarten. In der neuen App beginnt der Programmierbereich im lokalen Projektmodus. Lass einen Repository-Administrator die aktuellen Release-Tests prüfen und einen getrennten Migrationslauf mit freigegebenem Testskript für die exakte Release-SHA einrichten. Eine weitere Möglichkeit ist ein eigener, geprüfter PR, der zuerst den vertrauenswürdigen Browser-Test an beide Navigationsstände anpasst. Verwende für beide Wege die vorgeschriebenen Checks und die unabhängige Freigabe auf GitHub. [Prüfbericht](TEST-REPORT.md)
4. Öffne unter **Settings → Pages → Build and deployment** die Veröffentlichungsquelle. Prüfe vor dem Merge, welche Automatisierung durch die Freigabe startet. [GitHub – Pages-Veröffentlichungsquelle](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site)

| Einstellung | Verwendung |
| --- | --- |
| **Deploy from a branch** | Für die vorhandene Stammstruktur `main` und `/(root)` wählen. Die Dateien unter `speech-samples/` bleiben an ihrem Pfad. |
| **GitHub Actions** | Den bestehenden Pages-Workflow prüfen oder einen eigenen Pages-Workflow einrichten. Er baut aus dem freigegebenen Branch mit `python3 scripts/release.py pages` und verwendet `dist/pages/` als Pages-Artefakt. Der Workflow für isolierte Entwicklungstests erfüllt eine andere Aufgabe. |

5. Sobald der Kandidat geprüft und seine Veröffentlichung freigegeben ist, merge den Pull Request manuell in `main`. Notiere den Commit, der danach an der Spitze von `main` steht. Ein Merge-Commit kann eine andere SHA als der geprüfte Kandidaten-Commit haben. Unter **Actions** prüfst du den Pages-Deploy dieses neuen `main`-Stands und öffnest erst nach seinem Erfolg die Produktionsseite. [GitHub – Eigener Pages-Workflow](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages)

## 5. Beide Cloudflare-Worker mit dem freigegebenen Branch verbinden

1. Öffne das Cloudflare-Dashboard in Safari und wähle **Workers & Pages**. Öffne zunächst den vorhandenen Chat-Worker `hotteai-05d1`. Gehe zu **Settings → Builds → Git Repository** und prüfe unter **Manage** die Verbindung. Beim erstmaligen Verbinden wähle GitHub und erlaube der Integration den Zugriff auf `tonikausbrbannerh-ops/Hottttte`. Das Verbinden kann einen Build auslösen. Nimm es zum vorgesehenen Freigabezeitpunkt vor. [Cloudflare – Git-Verbindung](https://developers.cloudflare.com/workers/ci-cd/builds/git-integration/)
2. Verwende die Repository-Wurzel als **Root directory**. Die App-Worker werden aus JavaScript-Modulen durch Wrangler gebündelt. Trage für den jeweiligen Worker den passenden **Deploy command** ein. Der Worker-Name in der zugehörigen Wrangler-Datei muss zu dem Worker passen, den du im Dashboard bearbeitest. [Cloudflare – Build und Deploy](https://developers.cloudflare.com/workers/ci-cd/builds/configuration/)

| Worker | Einstieg und Konfiguration | Deploy command |
| --- | --- | --- |
| `hotteai-05d1` | `worker.js` und `wrangler.json` | `npx wrangler deploy --config wrangler.json` |
| `hotteai-development` | `dev-worker.js` und `wrangler.dev.json` | `npx wrangler deploy --config wrangler.dev.json` |

3. Setze unter **Settings → Builds → Branch control** den genehmigten Produktionsbranch `main`. Verwende **Enable Preview Builds** für ausdrücklich eingerichtete Vorschauzwecke. Für den hier beschriebenen reinen Freigabeablauf bleibt die Vorschauoption aus. Wiederhole die Prüfung und Konfiguration für `hotteai-development`. Commits auf dem Produktionsbranch lösen bei bestehender Git-Verbindung einen Produktionsbuild aus. [Cloudflare – Build-Branches](https://developers.cloudflare.com/workers/ci-cd/builds/build-branches/)
4. Prüfe unter **Settings → Variables and Secrets** die Laufzeitkonfiguration. Beide mitgelieferten Wrangler-Dateien verwenden `keep_vars: true`. Aktualisiere die bestehenden Worker mit ihren Namen und Bindings.

| Worker | Einträge für die bestehende Installation |
| --- | --- |
| Chat | `APP_TOKEN`, eingerichtete Anbieter-Secrets wie `GROQ_API_KEY`, vorhandenes `CHECKPOINT_SECRET` und die bisherigen Kosten- und Anbieterfreigaben |
| Entwicklung | `DEV_ACCESS_TOKEN` und `DEV_GITHUB_TOKEN` als Secrets, bestehende `DEV_JOBS`-Bindung, `DEV_GITHUB_REPO`, `DEV_BASE_BRANCH` und die erforderlichen Free-Only-Freigaben |

5. Für den Entwicklungs-Worker setze `DEV_FRONTEND_ORIGIN` auf `https://tonikausbrbannerh-ops.github.io`, ohne Seitenpfad oder abschließenden Schrägstrich. Der Chat-Worker dieses Repositorys verwendet dieselbe erlaubte Origin im Quellcode. In Safari erscheint in der Seitenadresse zusätzlich `/Hottttte/`, das ist der Pfad zur App. Der Wert für die Origin umfasst Protokoll und Host. [Cloudflare – Variablen und Secrets](https://developers.cloudflare.com/workers/configuration/secrets/)
6. Prüfe bei beiden Workern den abgeschlossenen Build und dessen Git-Commit in der Build-Historie. Der dort angezeigte `main`-Commit soll dem Veröffentlichungsstand auf GitHub entsprechen. Bei einer manuellen Wiederherstellung nutze die zuvor notierten freigegebenen Deployments und den zugehörigen Pages-Stand. [Cloudflare – Rollback](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/)

## 6. App auf dem iPhone aktualisieren und prüfen

1. Öffne die bestehende Produktionsadresse in Safari oder über das bereits installierte Symbol. Verwende dieselbe Origin und dasselbe Browserprofil für deine lokalen Daten. Für eine neue Installation wähle über das Safari-Teilen-Menü **Zum Home-Bildschirm**. [HotteAI öffnen](https://tonikausbrbannerh-ops.github.io/Hottttte/)
2. Öffne **Einstellungen & Modelle → Versionen → Versionen prüfen**. Wenn **App aktualisieren** angezeigt wird, tippe darauf. Eine ältere installierte Version kann zunächst einmaliges erneutes Öffnen benötigen, damit die neuen Update-Steuerungen erscheinen. Der App-Stand und der Chat-Worker zeigen nach der vollständigen Veröffentlichung jeweils **4.3.1**.
3. Prüfe die vorhandene Verbindung mit dem bisherigen privaten Chat-Zugangscode und öffne einen vorhandenen Chat. Öffne danach **Programmieren → GitHub** und verwende deine bisherige Entwicklungs-Worker-Adresse und den getrennten Entwicklungs-Zugangscode. Prüfe den Repository-Zugang, bevor du einen Auftrag startest.

## 7. Optionale Dienste auf einem Rechner einrichten

Der Sprachdienst und der Docker-Testdienst laufen als getrennte Prozesse auf einem dafür eingerichteten Rechner. Für Zugriff vom iPhone stelle den jeweiligen Dienst über eine erlaubte HTTPS-Adresse bereit. Die `APP_TOKEN`- und `DEV_ACCESS_TOKEN`-Zugänge der App bleiben von diesen Dienst-Zugangscodes getrennt.

- **Sprache** verwendet auf dem Dienstrechner Python und FFmpeg sowie separat installierte Modellgewichte. Dort liegen auch deine ausdrücklich freigegebenen Stimmreferenzen. Für HeyGen werden der API-Schlüssel und die private Voice-ID am Dienst eingerichtet. [Sprachdienst](voice-service/README.md)
- **Isolierte Node-Tests** verwenden den separaten Testdienst mit Docker. Trage seine Adresse und seinen Zugriffscode nur im lokalen Programmierbereich ein. [Testdienst](test-service/README.md)
