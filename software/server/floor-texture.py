"""Experimental texture heuristic for a fixed, calibrated camera; no image storage."""
import json
import sys
import cv2
import numpy as np

cv2.setNumThreads(1)


def classify(image):
    if image is None or image.shape != (480, 640):
        return 'unknown', 0
    # Centre at (50%, 80%). Reject clipped shadows, glare and strong seams.
    crop = image[304:464, 200:440]
    if np.mean((crop < 20) | (crop > 235)) > .08:
        return 'unknown', 0
    # Uncorrelated sensor noise can look like fine fibres after resizing.
    raw = crop.astype(np.float32)
    variance = raw.var()
    if variance > 16 and (np.diff(raw, axis=0).var() + np.diff(raw, axis=1).var()) > 3.2 * variance:
        return 'unknown', 0
    roi = cv2.resize(crop, (160, 120), interpolation=cv2.INTER_AREA)
    blur = cv2.GaussianBlur(roi, (5, 5), 1.1)
    residual = cv2.absdiff(roi, blur)
    edges = cv2.Canny(blur, 18, 45)
    density = (residual >= 5).reshape(4, 30, 4, 40).mean(axis=(1, 3))
    texture = float(density.mean())
    # Require distributed detail, not a single line or tile joint. Strong
    # directional gradients are more typical of boards than textile fibres.
    dx = cv2.Sobel(blur, cv2.CV_32F, 1, 0)
    dy = cv2.Sobel(blur, cv2.CV_32F, 0, 1)
    direction = np.hypot((dx*dx-dy*dy).mean(), (2*dx*dy).mean()) / (1 + (dx*dx+dy*dy).mean())
    if density.min() > .15 and direction < .35 and .035 < (edges > 0).mean() < .38:
        return 'rug', texture
    if density.max() < .025 and (edges > 0).mean() < .01:
        return 'hard', texture
    return 'unknown', texture


if __name__ == '__main__':
    data = np.frombuffer(sys.stdin.buffer.read(), dtype=np.uint8)
    surface, texture = classify(cv2.imdecode(data, cv2.IMREAD_GRAYSCALE))
    print(json.dumps(dict(surface=surface, texture=texture)))
