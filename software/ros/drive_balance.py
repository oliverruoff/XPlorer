"""Regulate both wheel speeds during straight manual drive."""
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
        self.reset_feedback()

    def reset_feedback(self):
        self.previous = None
        self.integral = [0., 0.]
        self.speed = [None, None]
        self.duties = None
        self.travel_difference = 0.

    def output(self, left, right, now):
        straight = left if left == right and abs(left) in self.PROFILES else None
        if straight != self.command:
            self.command = straight
            self.reset_feedback()
        if straight is None:
            return left, right
        direction = 1 if straight > 0 else -1
        if self.previous is not None and now - self.previous[1] > .25:
            self.reset_feedback()
        left_duty, right_duty = self.duties or self.PROFILES[abs(straight)][1]
        return direction * left_duty, direction * right_duty

    def observe(self, counts, timestamp, motor_duty, scales):
        if self.command is None:
            return
        direction = 1 if self.command > 0 else -1
        if len(motor_duty) != 2 or any(duty * direction <= 0 for duty in motor_duty):
            self.reset_feedback()
            return
        previous = self.previous
        self.previous = counts, timestamp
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
        if any(not 0 < distance <= 6000 * elapsed for distance in distances):
            # Do not drive harder into a stalled wheel or react to a counter reset.
            self.reset_feedback()
            return
        left, right = distances
        self.travel_difference = max(-240., min(240., self.travel_difference + left - right))
        sync = max(-300., min(300., 1.7 * self.travel_difference))
        target, initial = self.PROFILES[abs(self.command)]
        duties = []
        for index, (distance, setpoint) in enumerate(zip(distances, (target - sync, target + sync))):
            measured = distance / elapsed
            previous_speed = self.speed[index]
            speed = measured if previous_speed is None else .6 * measured + .4 * previous_speed
            self.speed[index] = speed
            error = setpoint - speed
            correction = max(-30., min(30., self.integral[index] + .10 * error * elapsed))
            duty = initial[index] + .025 * error + correction
            bounded = max(54, min(CONTROLLER_LIMIT, duty))
            if (duty - bounded) * error <= 0:
                self.integral[index] = correction
            duties.append(round(bounded))
        self.duties = tuple(duties)
