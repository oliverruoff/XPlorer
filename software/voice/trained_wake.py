"""Speaker-dependent wake word matching using local spectral templates."""
from array import array
import math
import sys


RATE = 16000
BLOCK = 320  # 20 ms
MIN_BLOCKS = 10
MAX_BLOCKS = 100
FRAMES = 24
FREQUENCIES = (250, 350, 480, 620, 800, 1020, 1300, 1650, 2100, 2650, 3350, 4200)
COEFFICIENTS = [2 * math.cos(2 * math.pi * hz / RATE) for hz in FREQUENCIES]
WINDOW = [0.5 - 0.5 * math.cos(2 * math.pi * i / (BLOCK - 1)) for i in range(BLOCK)]


class Phrase:
    """Keep only a short phrase bounded by silence; ignore continuous noise."""

    def __init__(self):
        self.noise = 35
        self.blocks = []
        self.quiet = 0
        self.overflow = False

    def feed(self, block):
        samples = array('h', block)
        if sys.byteorder != 'little':
            samples.byteswap()
        mean = sum(samples) / len(samples)
        rms = math.sqrt(sum((sample - mean) ** 2 for sample in samples) / len(samples))
        voiced = rms > max(95, self.noise * 3)
        if not self.blocks and not voiced:
            self.noise = 0.98 * self.noise + 0.02 * rms
            return None
        if len(self.blocks) < MAX_BLOCKS + 12:
            self.blocks.append(samples)
        else:
            self.overflow = True
            # A fan starting above the old threshold must not wedge the
            # detector indefinitely. Adapt only after a too-long phrase.
            self.noise = .95 * self.noise + .05 * min(rms, self.noise * 4)
        self.quiet = 0 if voiced else self.quiet + 1
        if self.quiet < 12:
            return None
        blocks = self.blocks[:-self.quiet] if not self.overflow else []
        self.blocks = []
        self.quiet = 0
        self.overflow = False
        if MIN_BLOCKS <= len(blocks) <= MAX_BLOCKS:
            return signature(blocks)
        return None


def signature(blocks):
    features = []
    for frame in range(FRAMES):
        index = round(frame * (len(blocks) - 1) / (FRAMES - 1))
        samples = [sample * weight for sample, weight in zip(blocks[index], WINDOW)]
        bands = []
        for coefficient in COEFFICIENTS:
            previous = before = 0.0
            for sample in samples:
                previous, before = sample + coefficient * previous - before, previous
            power = previous ** 2 + before ** 2 - coefficient * previous * before
            bands.append(math.log1p(max(0, power)))
        mean = sum(bands) / len(bands)
        norm = math.sqrt(sum((band - mean) ** 2 for band in bands)) or 1
        features.append([round(100 * (band - mean) / norm) for band in bands])
    return {'frames': features, 'blocks': len(blocks)}


def contour(features):
    """Suppress stationary room/mic coloration and smooth isolated spectral spikes."""
    frames = features['frames']
    baseline = [sum(band) / len(frames) for band in zip(*frames)]
    result = []
    for i in range(len(frames)):
        window = frames[max(0, i - 2):i + 3]
        values = [sum(band) / len(window) - .35 * base
                  for band, base in zip(zip(*window), baseline)]
        norm = math.sqrt(sum(x * x for x in values)) or 1
        result.append([100 * x / norm for x in values])
    return dict(blocks=features['blocks'], frames=result)


def similarity(first, second):
    if max(first['blocks'], second['blocks']) > 1.65 * min(first['blocks'], second['blocks']):
        return 0
    # Allow corresponding sounds to shift slightly in time within the phrase.
    previous = {0: 0.0}
    for i, frame in enumerate(first['frames'], 1):
        current = {}
        for j in range(max(1, i - 3), min(FRAMES, i + 3) + 1):
            distance = sum((a - b) ** 2 for a, b in zip(frame, second['frames'][j - 1])) / 20000
            current[j] = distance + min(previous.get(j - 1, math.inf),
                                        previous.get(j, math.inf) + 0.12,
                                        current.get(j - 1, math.inf) + 0.12)
        previous = current
    return round(max(0, 100 * (1 - .9 * previous[FRAMES] / FRAMES)))


def variation(phrase):
    frames = phrase['frames']
    return sum(sum((a-b)**2 for a, b in zip(x, y)) for x, y in
               zip(frames, frames[6:])) / (FRAMES - 6)


def score(features, examples, negatives=()):
    if not examples:
        return 0
    candidate = contour(features)
    # A steady tone can resemble the strongest vowel of a short name.
    references = [contour(x) for x in examples]
    typical = sorted(variation(ref) for ref in references)[len(references) // 2]
    if variation(candidate) < max(1000, .6 * typical):
        return 0

    def match(phrase):
        scores = sorted((similarity(phrase, ref) for ref in references), reverse=True)
        return round(sum(scores[:2]) / min(2, len(scores)))

    value = match(candidate)
    if value < 45:
        return value
    # If swapping the two halves sounds just as plausible, a vowel or a
    # repeated room noise probably dominates. Require evidence for word order.
    mid = FRAMES // 2
    frames = features['frames']
    swapped = contour(dict(features, frames=frames[mid:] + frames[:mid]))
    margin = value - match(swapped)
    value = max(0, value - max(0, 14 - margin))
    if negatives and max(similarity(candidate, contour(x)) for x in negatives) >= value - 3:
        return 0
    return value
