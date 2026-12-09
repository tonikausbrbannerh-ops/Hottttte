# Stimmenvergleich für Hotte

Piper hat beide MP3-Dateien lokal mit deutschen neuronalen Stimmen erzeugt. Die berlinisch-märkische Färbung ergibt sich aus dem Wortlaut der drei Vergleichssätze. Die App spielt diese kurzen Dateien als Hörproben ab.

| Datei | Stimme | Herkunft und Lizenz |
| --- | --- | --- |
| `thorsten.mp3` | Piper `de_DE-thorsten-medium` | Die deutschen Daten stammen aus [Thorsten-Voice](https://github.com/thorstenMueller/Thorsten-Voice) von Thorsten Müller und stehen unter [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/). Diese Modellrevision wurde auf Basis von `en_US-lessac-medium` feinabgestimmt. Für dessen ursprüngliche englische Trainingsaufnahmen gilt die [Lessac-Forschungslizenz](https://www.cstr.ed.ac.uk/projects/blizzard/2013/lessac_blizzard2013/license.html). [Modellkarte](https://huggingface.co/rhasspy/piper-voices/blob/375a0fe641dea077c2a47b4e9a056d6da521eed3/de/de_DE/thorsten/medium/MODEL_CARD) |
| `mls.mp3` | Piper `de_DE-mls-medium`, Sprecher 4536, Modellindex 1 | [Multilingual LibriSpeech](https://www.openslr.org/94/) von Vineel Pratap, Qiantong Xu, Anuroop Sriram, Gabriel Synnaeve und Ronan Collobert, deutsche Lesedaten von [Hans Hafen](https://librivox.org/reader/4536), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). [Modellkarte](https://huggingface.co/rhasspy/piper-voices/blob/375a0fe641dea077c2a47b4e9a056d6da521eed3/de/de_DE/mls/medium/MODEL_CARD) |

Die Audiodateien geben neue, synthetisch gesprochene Sätze wieder. Die Aufnahmen der Sprecher dienten als Trainingsdaten. Hörproben und App verwenden die [Piper-Stimmenmodelle](https://huggingface.co/rhasspy/piper-voices/tree/375a0fe641dea077c2a47b4e9a056d6da521eed3) aus Revision `375a0fe641dea077c2a47b4e9a056d6da521eed3`.

## Erzeugung der Hörproben

Verwendet wurden Python 3.12, `piper-tts==1.9.0`, `onnxruntime==1.32.0` und FFmpeg 7.1.5. Lege die `.onnx`- und `.onnx.json`-Dateien aus der verlinkten Modellrevision nebeneinander ab. Verwende dieselbe UTF-8-Textdatei für beide Modelle.

```text
Moin, Toni! Na, wat liegt heute an?
Mensch, Junge, dit kriegen wa schon hin!
Dit war wohl nüscht. Aber keen Stress, ick guck, wo der Fehler liegt.
```

```sh
python -m piper -m de_DE-thorsten-medium.onnx -i vergleich.txt -f thorsten.wav \
  --speaker 0 --length-scale 1.0 --sentence-silence 0.3 --volume 0.75
python -m piper -m de_DE-mls-medium.onnx -i vergleich.txt -f mls.wav \
  --speaker 1 --length-scale 1.0 --sentence-silence 0.3 --volume 0.75

ffmpeg -i thorsten.wav -map_metadata -1 -c:a libmp3lame -b:a 80k -ar 22050 -ac 1 thorsten.mp3
ffmpeg -i mls.wav -map_metadata -1 -c:a libmp3lame -b:a 80k -ar 22050 -ac 1 mls.mp3
```
