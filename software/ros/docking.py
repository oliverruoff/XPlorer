"""Bounded final approach policy for a commissioned camera marker and contact signal."""
from dataclasses import dataclass
from math import isfinite


@dataclass(frozen=True)
class Observation:
    distance: float | None
    bearing: float | None
    charging: bool | None
    clear: bool
    now: float
    observed_at: float


class DockApproach:
    def __init__(self, started, timeout=12., confirmations=3):
        self.deadline = started + timeout
        self.confirmations = confirmations
        self.positive = 0
        self.processed_at = None
        self.terminal = None

    def abort(self, status='cancelled'):
        self.terminal = status
        return status, 0., 0.

    def step(self, reading):
        if self.terminal:
            return self.terminal, 0., 0.
        if (reading.now >= self.deadline or not reading.clear
                or not 0 <= reading.now-reading.observed_at <= .25):
            return self.abort('blocked')
        if reading.observed_at != self.processed_at:
            self.positive = self.positive + 1 if reading.charging is True else 0
            self.processed_at = reading.observed_at
        if self.positive >= self.confirmations:
            return self.abort('completed')
        if self.positive:
            return 'confirming', 0., 0.
        distance, bearing = reading.distance, reading.bearing
        if distance is None or bearing is None:
            return 'waiting for marker', 0., 0.
        if not isfinite(distance) or not isfinite(bearing) or distance < 0:
            return self.abort('blocked')
        if distance <= .025:
            return 'waiting for charge', 0., 0.
        turn = max(-.18, min(.18, bearing))
        forward = 0. if abs(bearing) > .10 else min(.035, distance*.25)
        return 'aligning', forward, turn
