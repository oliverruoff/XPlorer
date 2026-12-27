#!/bin/sh
set -eu
dest="${XPLORER_PRESENCE_DIR:-$HOME/xplorer-runtime/presence}"
python3 -m venv "$dest"
"$dest/bin/pip" install --only-binary=:all: opencv-python-headless==5.1.0.95
cd "$dest"
curl -fsSL https://media.githubusercontent.com/media/opencv/opencv_zoo/main/models/face_detection_yunet/face_detection_yunet_2023mar.onnx -o yunet.tmp
echo "8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4  yunet.tmp" | sha256sum -c -
mv yunet.tmp yunet.onnx
