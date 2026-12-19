"""Regulate wheel speed and heading for straight manual and navigation commands."""
from odometry import counter_delta

MAX_DUTY = 180
# Protocol 2 accepts requests up to 180 on newer builds, but the installed
# ESP32 rejects the entire pair if either wheel exceeds 150.
CONTROLLER_LIMIT = 150


def controller_duties(left, right):
    peak = max(abs(left), abs(right))
    if peak <= CONTROLLER_LIMIT:
        return left, right
    return round(left * CONTROLLER_LIMIT / peak), round(right * CONTROLLER_LIMIT / peak)


class DriveBalance:
    # Nominal drive command: average encoder ticks per second and initial PWM
    # estimated from the loaded forward trials on the installed motors.
    PROFILES = {108: (1260, (132, 90)), 144: (1700, (136, 94)), 180: (1950, (147, 111))}

    def __init__(self):
        self.command = None
        self.parked = None
        self.reset_feedback()

    def reset_feedback(self):
        self.previous = None
        self.received = None
        self.integral = [0., 0.]
        self.speed = [None, None]
        self.duties = None
        self.travel_difference = 0.
        self.lateral = 0.

    def output(self, left, right, now):
        straight = left if left == right and abs(left) in self.PROFILES else None
        if straight != self.command:
            self.command = straight
            self.reset_feedback()
            # Include the unequal wheel travel during launch, before the first
            # telemetry frame reporting nonzero motor duty.
            if straight and self.parked and 0 <= now - self.parked[2] <= .15:
                self.previous = self.parked[:2]
                self.received = self.parked[2]
            self.parked = None
        if straight is None:
            return left, right
        direction = 1 if straight > 0 else -1
        if self.received is not None and now - self.received > .25:
            self.reset_feedback()
        left_duty, right_duty = self.duties or self.PROFILES[abs(straight)][1]
        return direction * left_duty, direction * right_duty

    def observe(self, counts, timestamp, motor_duty, scales, received=None):
        # Controller time measures the encoder interval. Host arrival time
        # is only a freshness check; serial reads may contain several frames.
        received = timestamp if received is None else received
        if len(motor_duty) == 2 and not any(motor_duty):
            self.reset_feedback()
            self.parked = tuple(counts), timestamp, received
            if self.command is not None:
                self.previous = self.parked[:2]
                self.received = received
            return
        self.parked = None
        if self.command is None:
            return
        direction = 1 if self.command > 0 else -1
        if len(motor_duty) != 2 or any(duty * direction <= 0 for duty in motor_duty):
            self.reset_feedback()
            return
        previous = self.previous
        self.previous = tuple(counts), timestamp
        self.received = received
        if previous is None:
            return
        old_counts, previous_time = previous
        elapsed = timestamp - previous_time
        if not 0 < elapsed <= .25:
            self.reset_feedback()
            return
        # Express both distances in average encoder ticks, preserving forward polarity.
        mean_scale = (abs(scales[0]) + abs(scales[1])) / 2
        distances = [direction * counter_delta(old, new) * scale / mean_scale
                     for old, new, scale in zip(old_counts, counts, scales)]
        if any(not 0 <= distance <= 6000 * elapsed for distance in distances):
            self.reset_feedback()
            return
        left, right = distances
        # Wheel travel difference is proportional to heading error. Its
        # integral over distance also brings the axle back towards the line.
        old = self.travel_difference
        self.travel_difference = max(-320., min(320., old + left - right))
        step = (left + right) * mean_scale / 2
        self.lateral = max(-90., min(90., self.lateral + (old + self.travel_difference) * .5 * step / .45))
        lead = self.travel_difference + self.lateral
        target, initial = self.PROFILES[abs(self.command)]
        if not left or not right:
            # Preserve the heading error across a missed tick. Only slow
            # the moving wheel; never increase power into a stalled wheel.
            last = self.duties or initial
            self.duties = tuple(max(54, value - 12) if delta else value
                                for value, delta in zip(last, distances))
            return
        sync = max(-400., min(400., 3.2 * lead))
        duties = []
        for index, (distance, setpoint) in enumerate(zip(distances, (target - sync, target + sync))):
            measured = distance / elapsed
            previous_speed = self.speed[index]
            speed = measured if previous_speed is None else .6 * measured + .4 * previous_speed
            self.speed[index] = speed
            error = setpoint - speed
            correction = max(-30., min(30., self.integral[index] + .10 * error * elapsed))
            # Trim the leading wheel directly, even when the trailing motor
            # is already at the ESP32 duty limit.
            trim = min(24., max(0., (lead if index == 0 else -lead) * .09))
            duty = initial[index] + .025 * error + correction - trim
            bounded = max(54, min(CONTROLLER_LIMIT, duty))
            if (duty - bounded) * error <= 0:
                self.integral[index] = correction
            duties.append(round(bounded))
        self.duties = tuple(duties)
