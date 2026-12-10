# Privater Sprachdienst für HotteAI

Der optionale Sprachdienst läuft auf deinem eigenen Rechner. Er erkennt deutsch gesprochene Audiodateien mit Faster Whisper Small auf der CPU. Mit Chatterbox Multilingual kann er aus einer von dir hochgeladenen Aufnahme deiner eigenen Stimme deutschsprachiges Audio erzeugen. Das Browser-Gerät darf ein anderes Gerät sein. Die Erkennung und Synthese laufen auf dem Sprachcomputer.

Diese Anleitung gilt für **Privater Sprachdienst**. Unter **Direkt über Chat-Worker (Cloudflare)** stehen zusätzlich Groq-Transkription und ein eigener HeyGen-Klon über die vorhandene Worker-Verbindung zur Verfügung. [Direkte Sprachdienste](../README.md#direkte-sprachdienste-im-cloudflare-chat-worker)

## Installieren

Verwende Python 3.11 oder 3.12 und FFmpeg 6.1 oder neuer mit Unterstützung für das `fd`-Protokoll. Starte die Befehle im HotteAI-Ordner.

```sh
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r voice-service/requirements.txt
python voice-service/service.py download stt
```

Für die eigene Stimme installierst du zusätzlich Chatterbox. Auf einem Linux-Rechner ohne GPU kannst du zuerst die CPU-Ausgabe von PyTorch installieren. Für einen anderen Rechner verwende die zu deinem System passenden PyTorch-Pakete.

```sh
python -m pip install --index-url https://download.pytorch.org/whl/cpu torch==2.6.0 torchaudio==2.6.0
python -m pip install -r voice-service/requirements-clone.txt
python voice-service/service.py download clone
```

Die Modelldateien benötigen rund 486 MB für Whisper und 3,21 GB für Chatterbox. Rechne zusätzlich mit Platz für die Python-Umgebung und mehreren GiB RAM für die Stimmensynthese. Die Synthese kann auf einer CPU länger dauern. `--device cuda` oder `--device mps` wählt ein verfügbares Gerät für Chatterbox. Whisper bleibt auf der CPU. Der Download bezieht festgelegte Revisionen und benötigt kein Konto. Die Modelle werden beim ersten Auftrag geladen. Der laufende Dienst lädt fehlende Modelle nicht herunter. [Faster Whisper Small](https://huggingface.co/Systran/faster-whisper-small/tree/536b0662742c02347bc0e980a01041f333bce120) · [Chatterbox Multilingual](https://huggingface.co/ResembleAI/chatterbox/tree/5bb1f6ee58e50c3b8d408bc82a6d3740c2db6e18)

Mit `python voice-service/service.py serve --prewarm-clone` lädt der Dienst Chatterbox und verarbeitet das gespeicherte Stimmprofil schon beim Start, sofern beides vorhanden ist. Verbinde die App, sobald das Terminal die Dienstadresse meldet. Die Modellgewichte und die vorbereitete Stimme bleiben anschließend im Sprachprozess. Der Prozess hält bis zu acht wiederverwendbare Audioclips und höchstens 4 MiB im Speicher. Ein Austausch oder das Löschen des Profils leert diesen Speicher. Neue Texte werden erst nach der Modellberechnung pro Abschnitt als WAV geliefert.

## Verbinden

Erzeuge einen eigenen zufälligen Zugangscode. Verwahre ihn außerhalb deines GitHub-Repositorys und gib ihn in HotteAI beim Verbinden des Sprachdienstes ein.

```sh
export HOTTEAI_VOICE_TOKEN="$(python -c 'import secrets; print(secrets.token_urlsafe(32))')"
python voice-service/service.py serve
```

Starte HotteAI auf demselben Rechner und verwende `http://127.0.0.1:8765` als Dienstadresse. Der voreingestellte Browser-Ursprung ist `https://tonikausbrbannerh-ops.github.io`. Bei einer eigenen HotteAI-Adresse setze `HOTTEAI_VOICE_ORIGIN` auf den exakten Ursprung ohne Pfad und ohne abschließenden Schrägstrich, etwa `http://127.0.0.1:3000`. Verwende `printf '%s\n' "$HOTTEAI_VOICE_TOKEN"` nur im privaten Terminal, wenn du den Zugangscode für die Verbindung brauchst.

Ein iPhone erreicht über `127.0.0.1` nur das iPhone selbst. Richte auf deinem eigenen Rechner eine für das iPhone erreichbare HTTPS-Adresse mit gültigem Zertifikat ein und trage diese in HotteAI ein. Ein eigener HTTPS-Reverse-Proxy kann den Dienst weiterhin über `127.0.0.1:8765` ansprechen. Setze den an den Dienst weitergereichten `Host` auf `127.0.0.1:8765` und erlaube für die erste Synthese mindestens vier Minuten Antwortzeit. Alternativ unterstützt der Dienst mit `--bind`, `--tls-cert`, `--tls-key` und `--host-header` eine direkte TLS-Verbindung. `--host-header` legt den exakten Host der Dienstadresse fest. Beschränke den Zugang auf dein eigenes Netz oder VPN.

Über **Sprachgespräch** verbindest du den privaten Dienst für die laufende Seite. Danach kannst du **Programmieren → Lokales Projekt → Programmierchat** öffnen und **Diktieren** wählen. Nach dem Beenden der Aufnahme erscheint der erkannte Text im Auftragsfeld. Du kannst ihn bearbeiten und selbst absenden. Für das Diktat genügt das installierte lokale Spracherkennungsmodell.

## Aufnahmen und Löschung

Lade eine klare Aufnahme deiner eigenen Stimme hoch und bestätige im Dialog deine Berechtigung. Der Dienst übernimmt eine einzelne Stimmprobe und legt die normalisierte WAV-Datei im privaten Datenordner ab. Unter Linux und macOS sind der Ordner nur für deinen Benutzer und die Referenzdatei im Modus 600 zugänglich. Der Standardpfad ist `~/.local/share/hotteai/voice`. `HOTTEAI_VOICE_DATA` oder das Argument `--data` wählt einen anderen privaten Ordner. Entfernen löscht das gespeicherte Stimmprofil und beendet den Modellprozess, damit er keine Referenz-Konditionierung im Speicher hält. Ein neues Profil ersetzt die bisherige Aufnahme atomar. Die Aufnahmen zur Spracherkennung werden nach Verarbeitung verworfen.

Für Aufnahmen akzeptiert der Dienst WAV, MP3, M4A/MP4 mit Audiospur, WebM, Ogg, AAC und FLAC. Die Stimmprobe muss 6 bis 30 Sekunden lang und höchstens 20 MiB groß sein. Für die Erkennung gelten höchstens 90 Sekunden und 6 MiB je Anfrage. Stille oder zu leise Stimmproben werden abgelehnt. Die Berechtigung ist eine ausdrückliche Bestätigung durch dich. Die Software kann die Identität einer Aufnahme nicht selbst feststellen. Chatterbox erzeugt seine reguläre Markierung im synthetisierten Audio.

## Optional vorhandene HeyGen-Stimme verbinden

Der kostenlose lokale Sprachdienst ist voreingestellt. Für HeyGen benötigst du einen API-Schlüssel und die `voice_id` deines eigenen aktiven Klons aus demselben Workspace. Lege für HotteAI einen Schlüssel für `voices:read` und `voices:write` an. Den Listeintrag findest du über `GET /v3/models/audio/voices?type=private`. Manche ältere Instant-Klone vor HeyGen Voice 1 sind für die derzeitige Sprach-API ungeeignet. [API-Schlüssel anlegen](https://platform.heygen.com/api-keys) · [Eigene Klone auflisten](https://developers.heygen.com/docs/voices/overview) · [Berechtigungen](https://developers.heygen.com/docs/api-key-permissions)

| Servervariable | Wert |
| --- | --- |
| `HOTTEAI_HEYGEN_ENABLED` | `true` macht die Alternative im Sprachdialog verfügbar |
| `HEYGEN_API_KEY` | Privates Secret des Betreibers für den Sprachdienst |
| `HOTTEAI_HEYGEN_VOICE_ID` | ID deines aktiven privaten Klons |
| `HOTTEAI_HEYGEN_MODEL` | Standard `heygen-voice-1-turbo-free` für Instant-Klone |
| `HOTTEAI_HEYGEN_ALLOW_PAID` | `true` nur nach ausdrücklicher Freigabe und expliziter Wahl von `heygen-voice-1` oder `heygen-voice-1-turbo` |

Speichere den Schlüssel als Server-Secret, zum Beispiel im Secret-Speicher deines Hosters. Für einen vorübergehenden Test in einem privaten Bash-Terminal kannst du ihn verdeckt mit `read -rs HEYGEN_API_KEY` eingeben und mit `export HEYGEN_API_KEY` an den Dienstprozess weitergeben. Gib ihn weder in HotteAI noch in einen Browser, Chat oder Git-Commit ein. Die App verbindet sich weiterhin mit dem separaten Zugangscode des Sprachdienstes. Den HeyGen-Schlüssel und die Voice-ID verwendet ausschließlich der Dienst.

Starte den Sprachdienst nach der Konfiguration neu. Öffne **Einstellungen & Modelle → Vorlesen → Antwortstimme einstellen**, wähle **HeyGen** und bestätige für die laufende Seite die Übermittlung der Antworttexte an HeyGen. Die Mikrofonaufnahmen verarbeitet weiterhin der lokale Sprachdienst. Die lokale Stimmreferenz bleibt auf deinem Rechner. HotteAI kann die ersten Audioabschnitte wiedergeben, während HeyGen den Rest liefert. Wenn ein Reverse Proxy vor dem Dienst läuft, schalte die Antwortpufferung für `/synthesize/heygen` ab. Du kannst im selben Dialog jederzeit die lokale Stimme auswählen.

HeyGen dokumentiert für reguläre API-Workspaces insgesamt drei kostenlose Turbo-Free-Generierungen. `heygen-voice-1-turbo-free` unterstützt nur Instant-Klone. Professionelle Klone benötigen das kostenpflichtige Standardmodell `heygen-voice-1`. Ein erschöpftes Kontingent oder ein Fehler führt zu einer Meldung in der App. Die App wechselt nie automatisch zu einer kostenpflichtigen Route. Die Freigabe einer kostenpflichtigen Route erfordert die separate Serverkonfiguration sowie deine Bestätigung in der App. [Streaming-API](https://developers.heygen.com/docs/reference/stream-speech) · [Modelle und Kontingente](https://developers.heygen.com/docs/voices/heygen-voice-speech)

Die offizielle API dokumentiert die Ausgabe von erzeugtem Audio. Für den Export von Modellgewichten oder des Stimmprofils zum lokalen Ausführen ist in der aktuellen öffentlichen Dokumentation keine Schnittstelle beschrieben. Für den unabhängigen Betrieb kannst du das getrennte Chatterbox-Profil mit deiner eigenen Originalaufnahme verwenden. [HeyGen-Stimmenverwaltung](https://developers.heygen.com/docs/voices/overview) · [Audioausgabe](https://developers.heygen.com/docs/reference/generate-model-speech)

## Schnittstellen

Jede Anfrage benötigt den konfigurierten Browser-Ursprung und `Authorization: Bearer <Zugangscode>`. Browser-Preflights prüfen Ursprung, Methode und angefragte Header. Der Status lädt keine Modelle und prüft nur, ob die erwarteten Modelldateien vorhanden sind.

| Methode und Pfad | Inhalt |
| --- | --- |
| `GET /health` | JSON mit `ok`, `profile`, `sttReady`, `cloneReady` und bei Freigabe dem HeyGen-Modus |
| `PUT /profile` | Audiodatei als Body und `X-Voice-Consent: own-voice` |
| `DELETE /profile` | Löscht die Stimmprobe |
| `POST /transcribe` | Audiodatei als Body, optional 16-kHz-Mono-WAV, liefert JSON mit `text` |
| `POST /synthesize` | JSON mit `text` bis 600 Zeichen, liefert eine Mono-WAV-Datei |
| `POST /synthesize/heygen` | JSON mit `text` bis 10.000 Zeichen und passende Bestätigung `X-Voice-Consent: heygen-free` oder `heygen-paid`, streamt WAV-Abschnitte als SSE |

Der lokale Modellprozess verarbeitet jeweils einen Auftrag. Bei einem zweiten lokalen Auftrag antwortet er mit HTTP 429. HeyGen hat einen getrennten Anfrageplatz, damit die lokale Spracherkennung auch während eines Streams starten kann. Die Zeitlimits für einen lokalen Modellauftrag betragen zwei Minuten für Erkennung und vier Minuten für Synthese. Enthält eine Aufnahme keinen erkennbaren Text, kann das Transkript leer sein. Ohne freigegebene Referenz oder installierte Modellgewichte liefert der Dienst eine Fehlermeldung.

Die Protokoll- und Decodertests benötigen FFmpeg. Sie prüfen Zugangsregeln, Dateigrenzen, echtes WAV- und M4A-Decoding, Speicherung und Löschung. Die einzelnen Modellaufrufe der Protokolltests prüfen Übergabedaten über einen Testadapter.

```sh
python -m unittest discover -s voice-service -v
```
