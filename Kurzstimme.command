#!/bin/zsh
set -eu
cd "${0:A:h}"
umask 077
if [[ -f data/studio/butler/metadata.csv && "${1:-}" != --eigene ]]; then
  data/studio/clone/bin/python software/studio/clone.py --butler
  open software/studio/vergleich.html
  stimmen=(Salon Bibliothek 'Kaminzimmer')
else
  data/studio/clone/bin/python software/studio/clone.py
  open "$(/usr/bin/python3 -c 'from pathlib import Path; print(Path("software/studio/vergleich.html").resolve().as_uri())')#eigene"
  stimmen=(Abenteuer Hoppla 'Gute Nacht')
fi
print 'Welche Hörprobe klingt nach Alf-E?'
select variante in "${stimmen[@]}" 'Nur anhören'; do
  case "$variante" in
    Abenteuer|Hoppla|'Gute Nacht'|Salon|Bibliothek|Kaminzimmer) break ;;
    'Nur anhören') exit 0 ;;
  esac
done
print 'Der Mac erzeugt die Sätze lokal und trainiert anschließend Piper.'
print 'Das kann mehrere Stunden dauern. Ctrl+C unterbricht, erneuter Start setzt gespeicherte Arbeit fort.'
select minuten in 5 30 60; do
  [[ -n "$minuten" ]] && break
done
caffeinate -i data/studio/clone/bin/python software/studio/clone.py --variant "$variante" --minutes "$minuten"
caffeinate -i data/studio/clone/bin/python software/studio/check.py "$variante"
caffeinate -i data/studio/venv/bin/python software/studio/train.py --variant "$variante"
print -r -- "$variante" > data/studio/klon/auswahl
open -R "data/studio/klon/$variante/training/Hoerprobe.wav"
