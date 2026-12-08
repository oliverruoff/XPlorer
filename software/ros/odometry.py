"""Encoder odometry using explicitly commissioned wheel measurements."""
from math import atan2, cos, isfinite, sin


def counter_delta(previous, current):
    return ((current - previous + 2**31) % 2**32) - 2**31


class WheelOdometry:
    def __init__(self, left_metres_per_tick, right_metres_per_tick, track_width, max_speed=.5):
        if (not all(map(isfinite, (left_metres_per_tick, right_metres_per_tick, track_width)))
                or not left_metres_per_tick or not right_metres_per_tick or track_width <= 0):
            raise ValueError('wheel calibration is required')
        self.scale = (left_metres_per_tick, right_metres_per_tick)
        self.track = track_width
        self.max_speed = max_speed
        self.last = None
        self.x = self.y = self.yaw = 0.
        self.net_ticks = [0, 0]
        self.travel_ticks = [0, 0]
        self.travel = 0.

    def update(self, counts, timestamp):
        previous = self.last
        self.last = counts, timestamp
        if previous is None:
            return None
        old_counts, previous_time = previous
        dt = timestamp - previous_time
        if not 0 < dt <= .5:
            return None
        deltas = [counter_delta(old, new) for old, new in zip(old_counts, counts)]
        left, right = [delta * scale for delta, scale in zip(deltas, self.scale)]
        distance = (left + right) / 2
        rotation = (right - left) / self.track
        if max(abs(left), abs(right)) / dt > self.max_speed:
            return None
        for index, delta in enumerate(deltas):
            self.net_ticks[index] += delta
            self.travel_ticks[index] += abs(delta)
        self.travel += abs(distance)
        half = rotation / 2
        chord = distance * sin(half) / half if abs(half) > 1e-8 else distance
        self.x += chord * cos(self.yaw + half)
        self.y += chord * sin(self.yaw + half)
        self.yaw = atan2(sin(self.yaw + rotation), cos(self.yaw + rotation))
        return self.x, self.y, self.yaw, distance / dt, rotation / dt
