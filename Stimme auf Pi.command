#!/bin/zsh
set -eu
cd "${0:A:h}/data/studio"
if [[ -f klon/auswahl ]]; then
  variante=$(<klon/auswahl)
  case "$variante" in
    Abenteuer|Hoppla|'Gute Nacht'|Salon|Bibliothek|Kaminzimmer) cd "klon/$variante" ;;
    *) exit 1 ;;
  esac
fi
if [[ ! -s training/alfi.onnx || ! -s training/alfi.onnx.json ]]; then
  print 'Bitte zuerst die Stimme trainieren und die Hörprobe prüfen.'
  exit 1
fi
read "antwort?Nur das fertige Modell und seine Konfiguration an Alf-E senden? [ja/nein] "
[[ "$antwort" == ja ]] || exit 0
pi=xplorer@xplorer.local
folder="xplorer-runtime/voice/studio-$(uuidgen)"
ssh "$pi" "mkdir -m 700 '$folder'"
scp training/alfi.onnx training/alfi.onnx.json "$pi:$folder/"
ssh "$pi" "xplorer-runtime/voice/pet/bin/python - '$folder'" <<'PY'
import os, sys
from pathlib import Path
from piper_tts import PiperVoice
folder = Path(sys.argv[1])
voice = PiperVoice.load(str(folder/'alfi.onnx'))
if voice.config.sample_rate != 22050 or not any(c.audio_int16_bytes for c in voice.synthesize('Hallo!')):
    raise SystemExit('Modellprüfung fehlgeschlagen.')
link = folder.parent/(folder.name+'.link')
link.symlink_to(folder.name)
os.replace(link, folder.parent/'studio')
PY
open http://xplorer.local:8080/settings
print 'Unter Audio die eigene Stimme auswählen, probehören und speichern.'
