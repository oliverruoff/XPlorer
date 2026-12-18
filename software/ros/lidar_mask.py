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
TRAY_SHADOWS = ((17, 33), (149, 165), (221, 233), (310, 321))
TRAY_BINS = frozenset(i for lo, hi in TRAY_SHADOWS for i in range(lo-1, hi+2))
# Weak, fluctuating rear echoes observed with 50 cm of clear space.
REAR_ECHOES = ((108, 110), (119, 119), (141, 144))
FRONT_EDGE = .105  # 112.5 mm chassis extent minus 7.5 mm uncertainty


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
        # Front-right LD19 spikes jump from metres to chassis range on a
        # single ray. Only reject a new weak spike with clear flanking rays.
        # A repeat, approaching object or broader contour passes immediately.
        then, previous = self.history[-1]
        def distant(value):
            return isfinite(value) and value > .75
        def clear_frame(frame):
            return all(distant(frame.get(j, (nan,))[0]) for j in range(257,261))
        if now-then <= .16:
            # Intermittent weak returns at the front lip, bracketed by
            # long rays. Never replace a suspect return with free space.
            if distant(result[264][0]) and distant(result[268][0]):
                group = range(265,268)
                hits = [(i, *result[i]) for i in group if not distant(result[i][0])]
                if all(.03 <= d <= .27 and 0 < power <= 115 for _, d, power in hits):
                    for i, d, _ in hits:
                        # The scan origin is 112.5 mm behind the front edge.
                        # Confirm external objects across space or time, even
                        # when a narrow target moves to the neighboring ray.
                        adjacent = any(j != i and other >= FRONT_EDGE and abs(d-other) <= .025
                                       for j, other, _ in hits)
                        # Allow approaching returns. A jump away of more than
                        # 3 cm per revolution does not confirm a weak echo.
                        repeated = all(
                            any(max(FRONT_EDGE, d-.03*age) <= frame.get(j, (inf,))[0] <= .75
                                for j in range(i-1,i+2))
                            for age, (_, frame) in enumerate(reversed(self.history), 1))
                        if d >= FRONT_EDGE and (adjacent or repeated):
                            continue
                        result[i] = (nan, 0.)
            # At the two left support edges, mixed returns jump between
            # inside the chassis and the support. Keep the angular mask fixed:
            # require a clear outer flank and evidence of the inside echo.
            for lo, hi, flank in ((15,15,14), (323,325,326)):
                if not distant(result[flank][0]):
                    continue
                rays = range(lo,hi+1)
                hits = [(i, *result[i]) for i in rays if not distant(result[i][0])]
                if not hits or not all(.03 <= d <= .17 and 0 < p <= 145 for _, d, p in hits):
                    continue
                if not any(.03 <= frame.get(i, (inf,))[0] < .10
                           for frame in (self.filtered, previous, self.history[0][1]) for i in rays):
                    continue
                for i, d, _ in hits:
                    if d >= .10 and (
                            any(other >= .10 and j != i and abs(d-other) <= .025 for j, other, _ in hits) or
                            any(.10 <= previous.get(j, (inf,))[0] <= .75 and
                                abs(previous[j][0]-d) <= .035 for j in rays)):
                        continue
                    result[i] = (nan, 0.)
            for i in (258, 259):
                distance, intensity = result[i]
                if not (.03 <= distance <= .20 and 0 < intensity <= 105 and
                        all(distant(result[j][0]) for j in range(257,261) if j != i)):
                    continue
                # An isolated hit inside the body followed by a jump away
                # is not confirmation. Never suppress a third consecutive hit.
                inside = [previous.get(j, (nan, 0.)) for j in range(257,261)]
                if clear_frame(previous) or (
                        clear_frame(self.history[0][1]) and
                        sum(distant(d) for d, _ in inside) == 3 and
                        any(.03 <= d < .10 and 0 < power <= 105 and distance-d > .03
                            for d, power in inside)):
                    result[i] = (nan, 0.)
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
