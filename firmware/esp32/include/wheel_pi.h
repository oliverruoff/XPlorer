#pragma once
#include <algorithm>
#include <cmath>
#include <cstdint>

// V commands are signed fractions of 2100 ticks/s, not raw PWM.
struct WheelPI {
  int sign = 0, duty = 0;
  uint32_t previous = 0, sampled = 0, moving = 0, startedAt = 0;
  int launchDuty = 0;
  float launchOffset = 0;
  float integral = 0, speed = 0;
  bool starting = false;

  bool update(int command, uint32_t ticks, uint32_t now, bool left, int nominal, float brake,
              bool softStart) {
    if (!command) { *this = WheelPI{}; return true; }
    const int dir = command > 0 ? 1 : -1;
    // Installed ROS calibration: 86.4 / 84.0 micrometres per tick.
    const float target = std::abs(command) * (2100.f / 180.f) * (left ? 85.2f / 86.4f : 85.2f / 84.f);
    // Bench feedforward; allow integral headroom for floor load.
    const float base = (left ? 27.f : 31.f) + target * .026f;
    if (dir != sign) {
      sign = dir;
      previous = ticks;
      sampled = moving = now;
      startedAt = now;
      integral = speed = 0;
      starting = softStart;
      // The loaded forward ramp reached rolling speed at a higher duty on
      // the left. Apply a bounded offset while the wheels are starting.
      launchOffset = softStart && dir > 0
        ? (left ? 10.f : -2.f) * std::min(std::abs(command) / 90.f, 1.f)
        : 0.f;
      launchDuty = int(std::round(base - 10.f + launchOffset));
      duty = dir * (starting ? launchDuty : int(std::round(base + 22.f)));
      return true;
    }
    const uint32_t dt = now - sampled;
    if (dt < 20) return true;
    const int32_t delta = int32_t(dir > 0 ? ticks - previous : previous - ticks);
    sampled = now;
    previous = ticks;
    if (dt > 120 || delta < -int32_t(6 * dt) || delta > int32_t(6 * dt)) return false;
    if (delta > 0) {
      moving = now;
    }
    if (now - moving >= (softStart ? 420u : 300u)) return false;
    // Keep the rise limit after the first tick: a sparse initial velocity
    // sample can otherwise jump from the launch ramp to high PI output.
    const uint32_t launchAge = now - startedAt;
    const int risePerSample = softStart && dir > 0 && left ? 4 : 3;
    const int launchCeiling = launchDuty + risePerSample * int(std::min(launchAge, 800u) / 20);
    const int ceiling = softStart ? std::min(150, launchCeiling) : 150;
    // Don't wind up against a jam or a wheel still coasting in reverse.
    if (delta <= 0) {
      if (starting) {
        const int boostLimit = int(std::round(base + 22.f + launchOffset));
        duty = dir * std::min(ceiling, boostLimit);
      }
      return true;
    }
    const float measured = delta * (1000.f / dt);
    speed = speed ? .6f * measured + .4f * speed : measured;
    // A few initial ticks can be drivetrain play or a brief twitch.
    // Keep launch assistance until we measure meaningful rolling speed.
    if (speed >= .25f * target) starting = false;
    const float error = target - speed;
    // Do not integrate the heading correction a second time. Otherwise the
    // accumulated trim keeps steering after the wheels have caught up.
    const float nominalError = target * std::abs(nominal) / std::abs(command) - speed;
    const float next = std::clamp(integral + .10f * nominalError * dt / 1000, -60.f, 100.f);
    const float launchAssist = launchOffset * (1.f - std::min(launchAge / 1000.f, 1.f));
    // Loaded forward ramp: the left drive needs more duty at rolling speed,
    // too. Scale the correction down for crawl speed; the PI corrects the
    // remaining error and for surfaces that differ from the test floor.
    const float rollingAssist = softStart && dir > 0
      ? (left ? 42.f : 23.f) * std::min(target / 1100.f, 1.f)
      : 0.f;
    const float raw = base + launchAssist + rollingAssist + .025f * error + next - brake;
    const float limited = std::clamp(raw, 0.f, float(ceiling));
    if ((raw - limited) * nominalError <= 0) integral = next;
    duty = dir * int(std::round(limited));
    return true;
  }
};

struct WheelDrive {
  WheelPI left, right;
  bool fault = false;
  int straight = 0;
  int leftDuty = 0, rightDuty = 0;
  float brake = 0;
  uint32_t originL = 0, originR = 0, straightSince = 0;
  // Use physical wheel travel, not equal ticks: the two encoder scales differ.
  // Apply the trim before the velocity PI so its integrator does not fight it.
  void synchronize(int& l, int& r, uint32_t a, uint32_t b,
                   uint32_t now = 0, bool softStart = false) {
    const int dir = l == r && l ? (l > 0 ? 1 : -1) : 0;
    if (!dir || dir != straight) {
      straight = dir;
      brake = 0;
      originL = b;
      originR = 0u - a;
      straightSince = now;
      return;
    }
    const float leadMm = dir * (int32_t(b - originL) * .0864f - int32_t(0u - a - originR) * .084f);
    const int speed = std::abs(l);
    const int ceiling = speed <= 90 ? 90 : 180;
    const int limit = std::min(speed <= 90 ? 20 : 24, speed / 4);
    const float closing = left.speed * .0864f - right.speed * .084f;
    // A loaded gearbox may need a larger PWM change than the permitted
    // velocity split provides. Only take torque away from the leading wheel.
    const float predicted = leadMm + .16f * closing;
    brake = std::clamp(4.f * predicted, -26.f, 26.f);
    if (softStart) {
      // Take torque from the leading wheel early, while the other wheel
      // is still building up speed. Ignore small tick excursions at rest.
      const float weight = 1.f - std::clamp((float(now - straightSince) - 800.f) / 600.f, 0.f, 1.f);
      const float extra = std::clamp((std::abs(leadMm) - 1.f) * 4.f, 0.f, 14.f);
      brake += std::copysign(extra * weight, leadMm);
    }
    const int trim = std::clamp(int(std::round(predicted * 5.f)), -limit, limit);
    l = dir * std::min(ceiling, speed - trim);
    r = dir * std::min(ceiling, speed + trim);
  }
  void update(int l, int r, uint32_t encoderA, uint32_t encoderB, uint32_t now,
              bool yawReady = false, int yawTrim = 0, bool softStart = false) {
    // Same physical mapping and forward polarity as bridge.py.
    if (!l && !r) fault = false;
    const int nominalL = l, nominalR = r;
    if (yawReady) {
      // Rebase the encoder-only fallback if the gyro drops out. Avoid two
      // outer loops fighting when the encoders and gyro disagree on slip.
      straight = 0;
      brake = 0;
    } else {
      synchronize(l, r, encoderA, encoderB, now, softStart);
    }
    if (fault || !left.update(l, encoderB, now, true, nominalL, std::max(0.f, brake), softStart) ||
        !right.update(r, 0u - encoderA, now, false, nominalR, std::max(0.f, -brake), softStart)) {
      fault = true;
      left = right = WheelPI{};
    }
    leftDuty = left.duty;
    rightDuty = right.duty;
    if (yawReady && l >= 65 && r >= 65 && leftDuty > 0 && rightDuty > 0) {
      // The encoder controllers set the average duty. Split it here so
      // their individual integrators cannot cancel the yaw correction.
      const int common = (leftDuty + rightDuty) / 2;
      const int feedforward = (l - r) / 6;
      const int split = std::clamp(feedforward + yawTrim, -common / 2, common / 2);
      leftDuty = std::clamp(common + split, 0, 150);
      rightDuty = std::clamp(common - split, 0, 150);
    }
  }
};
