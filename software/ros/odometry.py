"""Encoder odometry using explicitly commissioned wheel measurements."""
from math import atan2, cos, sin


def counter_delta(previous, current):
    return ((current - previous + 2**31) % 2**32) - 2**31


class WheelOdometry:
    def __init__(self, left_metres_per_tick, right_metres_per_tick, track_width):
        if not left_metres_per_tick or not right_metres_per_tick or track_width <= 0:
            raise ValueError('wheel calibration is required')
        self.scale = (left_metres_per_tick, right_metres_per_tick)
        self.track = track_width
        self.last = None
        self.x = self.y = self.yaw = 0.

    def update(self, counts, timestamp):
        previous = self.last
        self.last = counts, timestamp
        if previous is None:
            return None
        old_counts, previous_time = previous
        dt = timestamp - previous_time
        if not 0 < dt <= .5:
            return None
        left, right = [
            counter_delta(old, new) * scale
            for old, new, scale in zip(old_counts, counts, self.scale)
        ]
        distance = (left + right) / 2
        rotation = (right - left) / self.track
        if max(abs(left), abs(right)) / dt > .5:
            return None
        half = rotation / 2
        chord = distance * sin(half) / half if abs(half) > 1e-8 else distance
        self.x += chord * cos(self.yaw + half)
        self.y += chord * sin(self.yaw + half)
        self.yaw = atan2(sin(self.yaw + rotation), cos(self.yaw + rotation))
        return self.x, self.y, self.yaw, distance / dt, rotation / dt
