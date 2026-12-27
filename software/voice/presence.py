"""One local, anonymous check. Read two length-prefixed JPEGs, return one bit."""
import sys
import cv2
import numpy as np


def faces(detector):
    size = int.from_bytes(sys.stdin.buffer.read(4), 'big')
    if not 0 < size <= 2_000_000:
        raise ValueError('Missing image')
    image = cv2.imdecode(np.frombuffer(sys.stdin.buffer.read(size), np.uint8), cv2.IMREAD_COLOR)
    _, boxes = detector.detect(cv2.resize(image, (320, 240), interpolation=cv2.INTER_AREA))
    if boxes is None:
        return []
    return [(x + w/2, y + h/2, w) for x, y, w, h, *_ in boxes if min(w, h) >= 18]


if __name__ == '__main__':
    cv2.setNumThreads(2)
    detector = cv2.FaceDetectorYN.create(sys.argv[1], '', (320, 240), .86)
    first, second = faces(detector), faces(detector)
    found = any(abs(x-u) + abs(y-v) < max(40, w, size)
                for x, y, w in first for u, v, size in second)
    print(int(found))
