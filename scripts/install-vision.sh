#!/bin/sh
# Reuse the presence environment's OpenCV and NumPy on the Raspberry Pi.
set -eu
dest="${XPLORER_VISION_DIR:-$HOME/xplorer-runtime/vision}"
python="${XPLORER_PRESENCE_DIR:-$HOME/xplorer-runtime/presence}/bin/python"
mkdir -p "$dest"
cd "$dest"
"$python" -m pip install --only-binary=:all: --target lib --upgrade --no-deps ai-edge-litert==2.5.0
curl -fsSL https://raw.githubusercontent.com/google-coral/test_data/master/ssd_mobilenet_v2_coco_quant_postprocess.tflite -o ssd.tmp
echo "42fb3d70ffb7bb37dd518f730f7be784b831c2078f30c497d0019cc2e987fa26  ssd.tmp" | sha256sum -c -
mv ssd.tmp ssd.tflite
