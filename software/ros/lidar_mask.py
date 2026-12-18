"""Remove returns occluded by the four STEP v102 tray supports."""
from math import cos, inf, isfinite, nan, radians, sin, sqrt
from time import monotonic

# STEP slice at Z = 173.75 mm, relative to the nominal scan centre (x = -CAD Y, y = CAD X).
POLE_CENTERS = (
    (.086473430, -.083649870),
    (.086473430, .083649870),
    (-.037416675, -.083649870),
    (-.037416675, .083649870),
)
POLE_RADIUS = .012
POSITION_MARGIN = .003
RANGE_MARGIN = .012
SCAN_BINS = 360
# LD19 /scan_raw indices, 100 revolutions on the installed tray. The edge
# reflections extend beyond the nominal CAD shadows. Pad one bin per side.
TRAY_SHADOWS = ((17, 33), (149, 165), (222, 233), (310, 321))
TRAY_BINS = frozenset(i for lo, hi in TRAY_SHADOWS for i in range(lo-1, hi+2))
# Weak, fluctuating rear echoes observed with 50 cm of clear space.
REAR_ECHOES = ((108, 110), (119, 119), (141, 144))


def ray_circle(x, y, radius, dx, dy):
    along = x * dx + y * dy
    perpendicular = x * dy - y * dx
    if along <= 0 or abs(perpendicular) > radius:
        return None
    half_chord = sqrt(max(0., radius * radius - perpendicular * perpendicular))
    return max(0., along - half_chord), along + half_chord


class PoleMask:
    def __init__(self, x=0., y=0., yaw=0.):
        if not all(map(isfinite, (x, y, yaw))):
            raise ValueError('LiDAR planar transform must be finite')
        c, s = cos(yaw), sin(yaw)
        self.tray_bins = TRAY_BINS if x == y == 0 and abs(yaw + 1.53589) < .001 else frozenset()
        # Use the measured shadows instead of stacking two misaligned masks.
        self.centers = () if self.tray_bins else tuple(
            (c * (px-x) + s * (py-y), -s * (px-x) + c * (py-y))
            for px, py in POLE_CENTERS
        )

    @classmethod
    def from_transform(cls, transform, cad_offset='0,0'):
        values = [float(field) for field in transform.split(',')]
        if len(values) != 6 or not all(map(isfinite, values)):
            raise ValueError('XPLORER_LASER_TF requires finite x,y,z,yaw,pitch,roll values')
        _, _, _, yaw, pitch, roll = values
        # The robot TF origin can be at the wheel axle, away from CAD (0, 0).
        offset = [float(field) for field in cad_offset.split(',')]
        if len(offset) != 2 or not all(map(isfinite, offset)):
            raise ValueError('XPLORER_LASER_CAD_OFFSET requires finite x,y values')
        if max(abs(pitch), abs(roll)) > radians(3):
            raise ValueError('The LiDAR scan plane must be level within 3 degrees')
        return cls(*offset, yaw=yaw)

    def filter(self, angle, distance):
        dx, dy = cos(angle), sin(angle)
        for x, y in self.centers:
            nominal = ray_circle(x, y, POLE_RADIUS, dx, dy)
            if nominal and distance >= nominal[0] - RANGE_MARGIN:
                return nan
            padded = ray_circle(x, y, POLE_RADIUS + POSITION_MARGIN, dx, dy)
            if padded and (not isfinite(distance) or padded[0] - RANGE_MARGIN <= distance <= padded[1] + RANGE_MARGIN):
                return nan
        return distance


class ScanBins:
    """Keep raw and masked values separately when multiple returns share a bin."""

    def __init__(self, mask):
        self.mask = mask
        self.raw = {}
        self.filtered = {}
        self.history = []
        self.completed = None
        self.empty = [
            (nan if index in mask.tray_bins else mask.filter(radians(index-180), inf), 0.)
            for index in range(SCAN_BINS)
        ]

    def clear(self):
        # Commit only complete revolutions. Reading a frame twice cannot
        # confirm its own measurements.
        if self.completed is None:
            self.history.clear()
        else:
            self.history = [*self.history[-1:], self.completed]
        self.completed = None
        self.raw.clear()
        self.filtered.clear()

    def add(self, clockwise_degrees, distance, intensity):
        index = round((180-clockwise_degrees) % SCAN_BINS) % SCAN_BINS
        valid_range = distance if .03 <= distance <= 12. else inf
        self.raw[index] = (valid_range, float(intensity))
        # A blind sector must never clear map cells, even on a missing return.
        if index in self.mask.tray_bins:
            return
        filtered = self.mask.filter(radians(-clockwise_degrees), valid_range)
        previous = self.filtered.get(index)
        if previous is not None and isfinite(previous[0]) and (
            not isfinite(filtered) or previous[0] <= filtered
        ):
            return
        self.filtered[index] = (filtered, float(intensity) if isfinite(filtered) else 0.)

    def raw_scan(self):
        return [self.raw.get(index, (inf, 0.)) for index in range(SCAN_BINS)]

    def filtered_scan(self):
        result = [self.filtered.get(index, self.empty[index]) for index in range(SCAN_BINS)]
        if not self.mask.tray_bins:
            return result
        now = monotonic()
        self.completed = (now, self.filtered.copy())
        # Fail open to obstacle detection on startup or after a scan gap.
        if len(self.history) < 2 or now-self.history[0][0] > .4:
            return result
        for lo, hi in REAR_ECHOES:
            # Keep extended objects, strong returns and uncertain surroundings.
            if not all(isfinite(result[j][0]) and result[j][0] > .5
                       for j in (lo-1, hi+1)):
                continue
            for i in range(lo, hi+1):
                distance, intensity = result[i]
                if not (.03 <= distance <= .21 and 0 < intensity <= 115):
                    continue
                if not all(any(abs(frame.get(j, (inf,))[0]-distance) <= .01
                               for j in range(i-1, i+2))
                           for _, frame in self.history):
                    result[i] = (nan, 0.)
        return result
