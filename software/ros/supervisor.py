"""Independent command lease and hardware commissioning gate."""
from math import isfinite


class Supervisor:
    def __init__(self, timeout=0.18):
        self.timeout = timeout
        self.stop()

    def stop(self):
        self.owner = None
        self.until = 0
        self.velocity = (0.0, 0.0)

    def update(self, owner, linear, angular, now):
        if not isfinite(linear) or not isfinite(angular) or abs(linear) > .15 or abs(angular) > .7:
            self.stop()
            return False
        if self.owner is not None and self.owner != owner and now < self.until:
            return False
        self.owner = owner
        self.until = now + self.timeout
        self.velocity = (linear, angular)
        return True

    def output(self, now, telemetry_ready, obstacle_clear, dropoff_clear, commissioned):
        if now >= self.until or not all((telemetry_ready, obstacle_clear, dropoff_clear, commissioned)):
            self.stop()
        return self.velocity
