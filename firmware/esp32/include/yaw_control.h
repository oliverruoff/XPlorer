#pragma once
#include <algorithm>
#include <cmath>
#include <cstdint>

struct YawControl {
  // Match the installed ROS calibration and the V-command speed scale.
  static constexpr float trackMm = 180.f;
  static constexpr float wheelMmPerSecondPerUnit = 2100.f * .0852f / 180.f;
  // MPU6050 Z points up (identity XPLORER_IMU_TF), +Z is a left turn.
  static constexpr float radiansPerCount = .017453293f / 131.f;

  uint32_t previousLeft = 0, previousRight = 0;
  float bias = 0, biasSum = 0;
  unsigned biasSamples = 0;
  bool calibrated = false, tracking = false;
  float headingError = 0, filteredRate = 0, rateBias = 0;
  int appliedTrim = 0;

  // Return differential PWM, leaving common drive effort to the encoders.
  bool update(int l, int r, uint32_t leftTravel, uint32_t rightTravel,
              bool imuOk, int16_t rawZ, uint32_t dtMs, float wheelDifference, int& trim) {
    const bool stopped = !l && !r;
    const bool wheelsStill = leftTravel == previousLeft && rightTravel == previousRight;
    previousLeft = leftTravel;
    previousRight = rightTravel;
    const bool valid = imuOk && dtMs && dtMs <= 40;
    if (stopped && wheelsStill && valid && std::abs(int(rawZ)) < 5 * 131) {
      biasSum += rawZ;
      if (++biasSamples == 50) {
        bias = biasSum / biasSamples;
        calibrated = true;
        biasSamples = 0;
        biasSum = 0;
      }
    } else {
      biasSamples = 0;
      biasSum = 0;
    }

    trim = 0;
    // Pivots, docking/crawl speeds and tight curves keep their wheel
    // targets. The calibrated rolling controller is for forward travel.
    const bool rolling = l >= 65 && r >= 65 && std::min(l, r) * 2 >= std::max(l, r);
    if (!rolling || !valid || !calibrated) {
      tracking = false;
      headingError = 0;
      rateBias = 0;
      return false;
    }

    const float rate = (rawZ - bias) * radiansPerCount;
    // At a stop or after a missing sample, start a fresh heading reference.
    // The sample on entry can still describe the preceding idle interval.
    if (!tracking) {
      filteredRate = rate;
      appliedTrim = 0;
      tracking = true;
      return true;
    }
    const float dt = dtMs * .001f;
    filteredRate += dt / (.04f + dt) * (rate - filteredRate);
    const float targetRate = (r - l) * wheelMmPerSecondPerUnit / trackMm;
    headingError = std::clamp(headingError + (rate - targetRate) * dt, -.16f, .16f);
    const float wantedRate = targetRate - std::clamp(2.8f * headingError, -.34f, .34f);
    const float error = filteredRate - wantedRate;
    rateBias = std::clamp(rateBias + dt * (23.f * error - .55f * rateBias), -14.f, 14.f);
    const float encoderError = std::clamp(wheelDifference - trackMm * wantedRate, -60.f, 60.f);
    const int limit = 38;
    const float correction = 115.f * error + rateBias + .115f * encoderError;
    const int requestedTrim = std::clamp(int(std::round(correction)), -limit, limit);
    appliedTrim = std::clamp(appliedTrim, -limit, limit);
    appliedTrim += std::clamp(requestedTrim - appliedTrim, -4, 4);
    trim = appliedTrim;
    return true;
  }
};
