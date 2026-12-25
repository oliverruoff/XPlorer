#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../.."
uv venv --allow-existing --python 3.11 data/studio/clone
uv pip install --python data/studio/clone/bin/python mlx-audio==0.6.13 soundfile scipy faster-whisper
data/studio/clone/bin/python - <<'PY'
from huggingface_hub import snapshot_download
snapshot_download('mlx-community/Qwen3-TTS-12Hz-0.6B-Base-4bit',
                  revision='0d6bb6fe33f92d47a507e23b9148940e8366ab5b',
                  local_dir='data/studio/qwen')
from faster_whisper import WhisperModel
WhisperModel('base', device='cpu', compute_type='int8')
PY
if [[ ! -s data/studio/thorsten.ckpt ]]; then
  curl -fLsS --retry 2 -o data/studio/thorsten.part 'https://huggingface.co/datasets/rhasspy/piper-checkpoints/resolve/f16dcde7404c7b4ffe45f919b1c25cd62f14b1b1/de/de_DE/thorsten/medium/epoch%3D666-step%3D677672.ckpt'
  mv data/studio/thorsten.part data/studio/thorsten.ckpt
fi
