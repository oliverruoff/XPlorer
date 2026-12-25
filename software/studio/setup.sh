#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../.."
mkdir -p data/studio
cd data/studio
uv venv --allow-existing --python 3.11 venv
if [[ ! -d piper ]]; then
  git clone https://github.com/OHF-Voice/piper1-gpl.git piper
  git -C piper checkout 5c537beb366e6bec94f217a8a8953362d68b9922
fi
uv pip install --python venv/bin/python './piper[train]' 'torch==2.9.1' cython setuptools wheel onnx onnxscript
PATH="$PWD/venv/bin:$PATH" bash piper/build_monotonic_align.sh
cp -R piper/src/piper_tts/train/vits/monotonic_align/monotonic_align venv/lib/python3.11/site-packages/piper_tts/train/vits/monotonic_align/
if [[ ! -s kerstin.ckpt ]]; then
  curl -fLsS --retry 2 -o kerstin.part 'https://huggingface.co/datasets/rhasspy/piper-checkpoints/resolve/f16dcde7404c7b4ffe45f919b1c25cd62f14b1b1/de/de_DE/kerstin/medium/epoch%3D1999-step%3D108000.ckpt'
  mv kerstin.part kerstin.ckpt
fi
