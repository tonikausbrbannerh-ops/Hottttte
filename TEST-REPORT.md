# Prüfbericht: HotteAI 4.4.0 Core Edition

Basis: GitHub-main `f5be64f2093987e7b836127a5102829437bd00b6`, Dateibaum `f7a9f000dec9659cea109b5db3a6fe0cffcf660a`. Die unveränderte lokale Ausgangskopie wurde anhand des vollständigen Git-Dateibaums abgeglichen.

| Prüfung | Lokales Ergebnis |
| --- | --- |
| Node-Regressionstests (`npm test`, Node 22.16.0) | 157/157 bestanden |
| Exakte Zeilenanker und mehrdeutige Ersetzungen | Bestanden |
| Doppelte exportierte Funktionen und atomare Ablehnung | Bestanden |
| Statischer Pages-Build (`python3 scripts/release.py pages`) | Bestanden |
| Browser-Regressionstests | Nicht verifiziert: Chromium blockiert lokale HTTP-Navigation mit `ERR_BLOCKED_BY_ADMINISTRATOR` |
| Wrangler-Bundles beider Worker | Nicht verifiziert: keine installierten Wrangler-Abhängigkeiten; npm-Zugriff in dieser Umgebung nicht verfügbar |
| Unabhängige GitHub-Tests, Merge und Produktivdeployment | Ausstehend |

Die entfernten Sprachfunktionen und ihre spezifischen Tests gehören nicht mehr zum Produkt. Die verbleibenden Tests prüfen die weiter vorhandenen Funktionen; neue Regressionstests prüfen die Bearbeitungsfehler. Eine JavaScript-Syntaxprüfung ist kein vollständiger Nachweis der korrekten Programmlogik.

Die einmalige Migration verwendet einen separat freizugebenden vertrauenswürdigen Teststand, der nur den exakt festgelegten Core-Dateibaum mit den aktualisierten Tests und dem aktualisierten Build-Skript prüft. Andere Kandidaten unterliegen weiterhin der bisherigen Testbasis. Der geschützte Branch und der Pflichtstatus bleiben unverändert. Dieses Paket ist ein lokal geprüfter Quellcodekandidat, kein bereits freigegebenes oder bereitgestelltes Release.
