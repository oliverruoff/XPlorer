"""Offline encoder controller for the simulator's forward arc requests.

Not imported by the bridge. Inputs are velocity ratios, NOT raw motor PWM.
"""
from math import isfinite
from drive_balance import DriveBalance, MAX_DUTY
from odometry import counter_delta


class CurveLab:
    def __init__(self):
        self.previous = None
        self.integral = [0., 0.]

    @staticmethod
    def feedforward(index, speed):
        profiles = list(DriveBalance.PROFILES.values())
        for (lo, a), (hi, b) in zip(profiles, profiles[1:]):
            if lo <= speed <= hi:
                return a[index] + (b[index] - a[index]) * (speed - lo) / (hi - lo)
        raise ValueError('outside calibrated speed range')

    def stop(self):
        self.previous = None
        self.integral = [0., 0.]
        return 0, 0

    def update(self, command, counts, timestamp, scales):
        if (len(command) != 2 or len(counts) != 2 or len(scales) != 2 or
                not all(isfinite(x) for x in (*command, *scales, timestamp)) or
                not all(scales) or max(command) != 180 or min(command) < 108):
            return self.stop()
        targets = [v * DriveBalance.PROFILES[180][0] / 180 for v in command]
        base = [self.feedforward(i, v) for i, v in enumerate(targets)]
        previous = self.previous
        self.previous = tuple(counts), timestamp, targets
        if previous is None:
            return tuple(map(round, base))
        old, then, old_targets = previous
        dt = timestamp - then
        if not 0 < dt <= .25:
            return self.stop()
        mean = sum(map(abs, scales)) / 2
        speeds = [counter_delta(a, b) * scale / mean / dt
                  for a, b, scale in zip(old, counts, scales)]
        if any(not 0 < v <= 6000 for v in speeds):
            return self.stop()
        result = []
        for i, measured in enumerate(speeds):
            # The encoder interval belongs to the previous request. Do not
            # fight intentional wheel-speed differences as straight drift.
            error = old_targets[i] - measured
            correction = max(-30., min(30., self.integral[i] + .10 * error * dt))
            raw = base[i] + .025 * error + correction
            bounded = max(54, min(MAX_DUTY, raw))
            if (raw - bounded) * error <= 0:
                self.integral[i] = correction
            result.append(round(bounded))
        return tuple(result)
