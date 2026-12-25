# Alf-E auf dem Mac eine Stimme geben

## Kurzstimme

`Kurzstimme.command` erstellt drei KI-Hörproben. Bei lokal hinterlegten Butler-Referenzen in `data/studio/butler/metadata.csv` werden diese genutzt. `./Kurzstimme.command --eigene` verwendet die Aufnahmen aus dem Stimmstudio. Für drei verschiedene persönliche Proben die ersten sieben Sätze aufnehmen. Mikrofonaufnahmen, Referenzen, synthetische Sätze und Modelle bleiben außerhalb des Git-Repositorys unter `data/studio/`.

Im Terminal eine Variante und die gewünschte Anzahl Minuten wählen. Qwen3-TTS erzeugt die Sätze lokal, Whisper prüft den Wortlaut und aussortierte Sätze stehen in `rejected.csv`. Diese automatische Prüfung erkennt nicht alle Fehler. Piper trainiert auf den angenommenen Sätzen mit dem deutschen Basismodell Thorsten für den Butler bzw. Kerstin für persönliche Aufnahmen. `data/studio/klon/<Variante>/training/Hoerprobe.wav` ist die spätere Piper-Stimme. Sie kann deutlich von der Qwen-Probe abweichen. Ein kurzer Lauf ist nur zum Ausprobieren gedacht.

`Stimme auf Pi.command` nimmt die zuletzt erfolgreich trainierte Kurzstimme aus `data/studio/klon/auswahl`. Für das klassische Training die Datei `auswahl` vorher umbenennen. Bei einer neuen Installation nach `setup.sh` auch `bash software/studio/setup-clone.sh` ausführen. Die Referenzen sind nicht Teil der Installation. Für private Stimmprofile die Einwilligung und Nutzungsrechte beachten und KI-Hörproben als synthetisch kennzeichnen.

## Training mit eigenen Aufnahmen

1. `Stimmstudio.command` im Projektordner öffnen. Im Browser den Mikrofonzugriff erlauben. Für jeden Satz aufnehmen, stoppen, anhören und bei Bedarf neu aufnehmen. Der Text ist editierbar. Nur eigene Sprache ohne Musik oder andere Personen aufnehmen. Den Abstand zum Mikrofon und die Sprechweise möglichst gleich halten.
2. `Stimme trainieren.command` startet lokal auf der CPU. Fünf Minuten und 50 Sätze sind die technische Untergrenze für einen Versuch. Für mehr Vielfalt 30–60 Minuten anstreben und die vorgeschlagenen Sätze durch eigene ergänzen. Das Training kann viele Stunden dauern. Zehn Epochen sind ein erster Hörtest. Für weitere Epochen im Projektordner `./Stimme\ trainieren.command --epochs 20` aufrufen. Die Zahl ist die Gesamtzahl. Das Training setzt am letzten vollständig gespeicherten Durchlauf an.
3. `data/studio/training/Hoerprobe.wav` anhören. Nur bei zufriedenstellender Qualität `Stimme auf Pi.command` öffnen. Das Skript überträgt per SSH ausschließlich das ONNX-Modell und die Piper-Konfiguration. Der Pi testet die Synthese ohne Lautsprecher. In den Audio-Einstellungen die Seite neu laden, „Eigene Stimme“ auswählen, anhören und speichern. Die bisherige Stimme bleibt auswählbar.

Aufnahmen und Transkripte liegen in `data/studio/aufnahmen`, Modell und Zwischenstände unter `data/studio/training`. Auch das Modell enthält persönliche Stimmmerkmale. Alle Dateien unter `data/` sind von Git ausgeschlossen. Für ein neues Projekt beide Ordner bei geschlossenem Studio und beendetem Training umbenennen. Den lokalen Server mit Ctrl+C im Terminal beenden.

Auf einem neuen Apple-Silicon-Mac mit Xcode Command Line Tools und `uv` einmal `bash software/studio/setup.sh` ausführen. Die Einrichtung lädt Piper und den deutschen [Kerstin-Medium-Checkpoint](https://huggingface.co/datasets/rhasspy/piper-checkpoints/tree/main/de/de_DE/kerstin/medium). Mehrere GB freien Platz einplanen. Technischer Test mit künstlichem Signal: `data/studio/venv/bin/python software/studio/train.py --smoke`. Die Ausgabe liegt separat in `data/studio/testlauf`.
