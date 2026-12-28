"""One local detector per session. Receive MJPEG frames, return normalized COCO boxes."""
import json
import sys
import zipfile
from pathlib import Path

import cv2
import numpy as np

root = Path(sys.argv[1])
sys.path.insert(0, str(root / "lib"))
from ai_edge_litert.interpreter import Interpreter

cv2.setNumThreads(1)
model = root / "ssd.tflite"
with zipfile.ZipFile(model) as archive:
    labels = archive.read("coco_labels.txt").decode().splitlines()
net = Interpreter(model_path=str(model), num_threads=2)
net.allocate_tensors()
source = net.get_input_details()[0]["index"]
outputs = [out["index"] for out in net.get_output_details()]
net.set_tensor(source, np.zeros((1, 300, 300, 3), dtype=np.uint8))
net.invoke()
print("ready", flush=True)
stream = sys.stdin.buffer
while header := stream.read(4):
    size = int.from_bytes(header, "big")
    if len(header) != 4 or not 0 < size <= 2_000_000:
        raise ValueError("Invalid frame")
    image = cv2.imdecode(np.frombuffer(stream.read(size), np.uint8), cv2.IMREAD_COLOR)
    rgb = cv2.cvtColor(cv2.resize(image, (300, 300)), cv2.COLOR_BGR2RGB)
    net.set_tensor(source, rgb[None])
    net.invoke()
    boxes, classes, scores, count = [net.get_tensor(idx)[0] for idx in outputs]
    result = []
    for i in range(int(count)):
        label = labels[int(classes[i])]
        if scores[i] < .45 or label == "n/a":
            continue
        top, left, bottom, right = np.clip(boxes[i], 0, 1).tolist()
        result.append(dict(label=label, score=float(scores[i]), x=(left + right) / 2,
                           y=(top + bottom) / 2, w=right - left, h=bottom - top))
    print(json.dumps(result, allow_nan=False), flush=True)
