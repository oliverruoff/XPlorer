#pragma once
#include <algorithm>
#include <cmath>
#include <cstdint>

// V commands are signed fractions of 2100 ticks/s, not raw PWM.
struct WheelPI {
  int sign = 0, duty = 0;
  uint32_t previous = 0, sampled = 0, moving = 0;
  float integral = 0, speed = 0;

  bool update(int command, uint32_t ticks, uint32_t now, bool left, int nominal, float brake) {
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
      integral = speed = 0;
      duty = dir * int(std::round(base + 22.f));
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
    // Do not integrate the heading correction a second time. Otherwise the
    // accumulated trim keeps steering after the wheels have caught up.
    const float nominalError = target * std::abs(nominal) / std::abs(command) - speed;
    const float next = std::clamp(integral + .10f * nominalError * dt / 1000, -60.f, 100.f);
    const float raw = base + .025f * error + next - brake;
    const float limited = std::clamp(raw, 0.f, 150.f);
    if ((raw - limited) * nominalError <= 0) integral = next;
    duty = dir * int(std::round(limited));
    return true;
  }
};

struct WheelDrive {
  WheelPI left, right;
  bool fault = false;
  int straight = 0;
  float brake = 0;
  uint32_t originL = 0, originR = 0;
  // Use physical wheel travel, not equal ticks: the two encoder scales differ.
  // Apply the trim before the velocity PI so its integrator does not fight it.
  void synchronize(int& l, int& r, uint32_t a, uint32_t b) {
    const int dir = l == r && l ? (l > 0 ? 1 : -1) : 0;
    if (!dir || dir != straight) {
      straight = dir;
      brake = 0;
      originL = b;
      originR = 0u - a;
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
    const int trim = std::clamp(int(std::round(predicted * 5.f)), -limit, limit);
    l = dir * std::min(ceiling, speed - trim);
    r = dir * std::min(ceiling, speed + trim);
  }
  void update(int l, int r, uint32_t encoderA, uint32_t encoderB, uint32_t now) {
    // Same physical mapping and forward polarity as bridge.py.
    if (!l && !r) fault = false;
    const int nominalL = l, nominalR = r;
    synchronize(l, r, encoderA, encoderB);
    if (fault || !left.update(l, encoderB, now, true, nominalL, std::max(0.f, brake)) ||
        !right.update(r, 0u - encoderA, now, false, nominalR, std::max(0.f, -brake))) {
      fault = true;
      left = right = WheelPI{};
    }
  }
};
