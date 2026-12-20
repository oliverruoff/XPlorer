#pragma once
#include <algorithm>
#include <cmath>
#include <cstdint>

// V commands are signed fractions of 2100 ticks/s, not raw PWM.
struct WheelPI {
  int sign = 0, duty = 0;
  uint32_t previous = 0, sampled = 0, moving = 0;
  float integral = 0, speed = 0;

  bool update(int command, uint32_t ticks, uint32_t now, bool left) {
    if (!command) { *this = WheelPI{}; return true; }
    const int dir = command > 0 ? 1 : -1;
    // Installed ROS calibration: 86.4 / 84.0 micrometres per tick.
    const float target = std::abs(command) * (2100.f / 180.f) * (left ? 85.2f / 86.4f : 85.2f / 84.f);
    // Interpolate the measured launch duties at 1400 and 1850 ticks/s.
    const float base = left ? 138.f + (target - 1400) * (8.f / 450)
                            : 96.f + (target - 1400) * (12.f / 450);
    if (dir != sign) {
      sign = dir;
      previous = ticks;
      sampled = moving = now;
      integral = speed = 0;
      duty = dir * int(std::round(std::min(150.f, base)));
      return true;
    }
    const uint32_t dt = now - sampled;
    if (dt < 20) return true;
    const int32_t delta = int32_t(dir > 0 ? ticks - previous : previous - ticks);
    sampled = now;
    previous = ticks;
    if (dt > 120 || delta < -int32_t(6 * dt) || delta > int32_t(6 * dt)) return false;
    if (delta > 0) moving = now;
    if (now - moving >= 300) return false;
    // Don't wind up against a jam or a wheel still coasting in reverse.
    if (delta <= 0) return true;
    const float measured = delta * (1000.f / dt);
    speed = speed ? .6f * measured + .4f * speed : measured;
    const float error = target - speed;
    const float next = std::clamp(integral + .10f * error * dt / 1000, -60.f, 60.f);
    const float raw = base + .025f * error + next;
    const float limited = std::clamp(raw, 0.f, 150.f);
    if ((raw - limited) * error <= 0) integral = next;
    duty = dir * int(std::round(limited));
    return true;
  }
};

struct WheelDrive {
  WheelPI left, right;
  bool fault = false;
  void update(int l, int r, uint32_t encoderA, uint32_t encoderB, uint32_t now) {
    // Same physical mapping and forward polarity as bridge.py.
    if (!l && !r) fault = false;
    if (fault || !left.update(l, encoderB, now, true) ||
        !right.update(r, 0u - encoderA, now, false)) {
      fault = true;
      left = right = WheelPI{};
    }
  }
};
