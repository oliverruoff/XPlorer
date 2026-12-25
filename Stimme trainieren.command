#!/bin/zsh
set -eu
cd "${0:A:h}"
data/studio/venv/bin/python software/studio/train.py "$@"
open -R data/studio/training/Hoerprobe.wav
