#include "wheel_pi.h"
#include <Arduino.h>
#include <Wire.h>
#include <soc/gpio_struct.h>
#include "drive.h"
#include "yaw_control.h"

namespace {
// Physical left/right order, consistent with the dashboard encoder labels.
constexpr int motorPins[] = {4, 26, 18, 14};
// Move the PWM carrier above the audible band.
constexpr int motorPwmHz = 24000;
constexpr int motorPwmMax = 255;
int motorDuty[2] = {};
constexpr int leftA = 39, leftB = 35, rightA = 17, rightB = 33;
constexpr int imuAddress = 0x68, powerAddress = 0x40;
DRAM_ATTR const int8_t direction[] = {0, -1, 1, 0, 1, 0, 0, -1, -1, 0, 0, 1, 0, 1, -1, 0};
constexpr int driveProtocol = 3;
#ifdef XPLORER_ENCODER_ONLY
constexpr bool useYawControl = false;
#else
constexpr bool useYawControl = true;
#endif
WheelDrive drive;
YawControl yaw;
portMUX_TYPE encoderLock = portMUX_INITIALIZER_UNLOCKED;
volatile uint32_t leftTicks = 0, rightTicks = 0;
volatile uint32_t leftTravel = 0, rightTravel = 0;
volatile uint32_t leftEdges[2] = {}, rightEdges[2] = {};
volatile uint8_t leftState = 0, rightState = 0;
DriveLease lease;
char line[32];
size_t length = 0;
bool discard = false;
uint32_t lastTelemetry = 0;
uint32_t lastControl = 0;
uint8_t imu[14] = {};
bool imuConfigured = false, imuOk = false;
bool motorsActive = false;
#ifdef XPLORER_PWM_DIAGNOSTIC
bool diagnosticPwm = false;
constexpr uint32_t telemetryPeriodMs = 40;
#else
constexpr uint32_t telemetryPeriodMs = 100;
#endif

uint8_t IRAM_ATTR encoderState(int a, int b) {
  const uint32_t upper = GPIO.in1.val;
  const uint32_t phaseA = a >= 32 ? upper >> (a - 32) : GPIO.in >> a;
  return ((phaseA & 1) << 1) | ((upper >> (b - 32)) & 1);
}

void IRAM_ATTR encoder(volatile uint32_t& ticks, volatile uint32_t& travel, volatile uint32_t* edges, volatile uint8_t& last, int a, int b) {
  portENTER_CRITICAL_ISR(&encoderLock);
  const uint8_t current = encoderState(a, b);
  const uint8_t changed = last ^ current;
  if (changed & 2) ++edges[0];
  if (changed & 1) ++edges[1];
  const int8_t delta = direction[(last << 2) | current];
  ticks += delta;
  travel += delta != 0;
  last = current;
  portEXIT_CRITICAL_ISR(&encoderLock);
}
void IRAM_ATTR leftInterrupt() { encoder(leftTicks, leftTravel, leftEdges, leftState, leftA, leftB); }
void IRAM_ATTR rightInterrupt() { encoder(rightTicks, rightTravel, rightEdges, rightState, rightA, rightB); }

void motor(int channel, int duty) {
  motorDuty[channel / 2] = duty;
  if (!duty) {
    ledcWrite(channel, 0);
    ledcWrite(channel + 1, 0);
    return;
  }
  // Keep one DRV8871 input high through wake-up. PWM on the other
  // alternates drive (one high) and slow-decay braking (both high).
  const int held = channel + (duty < 0);
  const int modulated = channel + (duty > 0);
  ledcWrite(held, motorPwmMax);
  ledcWrite(modulated, motorPwmMax - abs(duty));
}

bool readRegisters(int address, int reg, uint8_t* data, uint8_t size) {
  Wire.beginTransmission(address);
  Wire.write(reg);
  if (Wire.endTransmission(false) != 0 || Wire.requestFrom(uint8_t(address), size) != size) return false;
  for (uint8_t i = 0; i < size; i++) data[i] = Wire.read();
  return true;
}
int16_t signedWord(const uint8_t* data) { return int16_t((uint16_t(data[0]) << 8) | data[1]); }

bool configureImu() {
  Wire.beginTransmission(imuAddress);
  Wire.write(0x6b);
  Wire.write(0);
  if (Wire.endTransmission() != 0) return false;
  Wire.beginTransmission(imuAddress);
  Wire.write(0x1a);
  Wire.write(3);  // 44 Hz gyro low-pass filter.
  Wire.write(0);  // ±250 degrees/s.
  return Wire.endTransmission() == 0;
}

void telemetry(uint32_t now) {
  unsigned long left, right, la, lb, ra, rb, leftMoved, rightMoved;
  portENTER_CRITICAL(&encoderLock);
  left = leftTicks;
  right = rightTicks;
  la = leftEdges[0];
  lb = leftEdges[1];
  ra = rightEdges[0];
  rb = rightEdges[1];
  leftMoved = leftTravel;
  rightMoved = rightTravel;
  portEXIT_CRITICAL(&encoderLock);
  uint8_t bus[2], shunt[2];
  const bool powerOk = readRegisters(powerAddress, 2, bus, 2) && readRegisters(powerAddress, 1, shunt, 2);
  char packet[224];
  const int size = snprintf(packet, sizeof packet,
    "T %lu %lu %d %d %d %d %d %d %.4f %.4f %d %lu %lu %lu %lu %lu %lu %lu %d %d %d %.2f\n",
    left, right, imuOk, powerOk,
    imuOk ? signedWord(imu) : 0, imuOk ? signedWord(imu + 2) : 0,
    imuOk ? signedWord(imu + 4) : 0, imuOk ? signedWord(imu + 12) : 0,
    powerOk ? uint16_t(signedWord(bus)) * .00125 : 0.0,
    powerOk ? signedWord(shunt) * .00125 : 0.0, driveProtocol,
    static_cast<unsigned long>(now), la, lb, ra, rb, leftMoved, rightMoved,
    motorDuty[0], -motorDuty[1],
    imuOk ? signedWord(imu + 6) : 0, temperatureRead());
  if (size > 0 && size < int(sizeof packet) && Serial.availableForWrite() >= size) {
    Serial.write(reinterpret_cast<const uint8_t*>(packet), size);
  }
}

void consume(char c) {
  if (c == '\r') return;
  if (c != '\n') {
    if (discard) return;
    if (length == sizeof line - 1 || c < ' ' || c > '~') {
      lease.stop();
      discard = true;
    } else line[length++] = c;
    return;
  }
  line[length] = 0;
  int left, right;
#ifdef XPLORER_PWM_DIAGNOSTIC
  diagnosticPwm = !discard && parseDuty(line, left, right, 'P') &&
                  left >= 0 && right >= 0 && left <= 130 && right <= 130;
  if (diagnosticPwm) {
    lease.update(left, right, millis());
  } else
#endif
  if (!discard && parseDuty(line, left, right, 'V')) {
    lease.update(left, right, millis());
  }
  else lease.stop();
  length = 0;
  discard = false;
}
}

void setup() {
  for (const int pin : motorPins) {
    digitalWrite(pin, LOW);
    pinMode(pin, OUTPUT);
  }
  for (int i = 0; i < 4; i++) {
    ledcSetup(i, motorPwmHz, 8);
    ledcWrite(i, 0);
    ledcAttachPin(motorPins[i], i);
  }
  pinMode(leftA, INPUT);
  pinMode(leftB, INPUT);
  pinMode(rightA, INPUT_PULLUP);
  pinMode(rightB, INPUT_PULLUP);
  leftState = encoderState(leftA, leftB);
  rightState = encoderState(rightA, rightB);
  attachInterrupt(leftA, leftInterrupt, CHANGE);
  attachInterrupt(leftB, leftInterrupt, CHANGE);
  attachInterrupt(rightA, rightInterrupt, CHANGE);
  attachInterrupt(rightB, rightInterrupt, CHANGE);
  Wire.begin(21, 22);
  Wire.setTimeOut(3);
  imuConfigured = configureImu();
  Serial.setTxBufferSize(512);
  Serial.begin(115200);
}

void loop() {
  for (int budget = 32; budget && Serial.available(); budget--) consume(char(Serial.read()));
  const uint32_t now = millis();
  lease.tick(now);
  const uint32_t dt = now - lastControl;
  if (!lease.left && !lease.right && (motorsActive || drive.fault)) {
    drive.update(0, 0, 0, 0, now);
    motor(0, 0);
    motor(2, 0);
    motorsActive = false;
    yaw.tracking = false;
    yaw.headingError = 0;
    yaw.rateBias = 0;
  }
  if (dt >= 20) {
    lastControl = now;
    imuOk = imuConfigured && readRegisters(imuAddress, 0x3b, imu, sizeof imu);
    lease.tick(millis());
    int leftDuty, rightDuty;
#ifdef XPLORER_PWM_DIAGNOSTIC
    if (diagnosticPwm) {
      drive.update(0, 0, 0, 0, now);
      leftDuty = lease.left;
      rightDuty = lease.right;
    } else
#endif
    {
      portENTER_CRITICAL(&encoderLock);
      const uint32_t a = leftTicks, b = rightTicks, aTravel = leftTravel, bTravel = rightTravel;
      portEXIT_CRITICAL(&encoderLock);
      int trim;
      const float wheelDifference = drive.right.speed * .084f - drive.left.speed * .0864f;
      const bool yawReady = yaw.update(lease.left, lease.right, bTravel, aTravel,
                                       imuOk, signedWord(imu + 12), dt, wheelDifference, trim);
      drive.update(lease.left, lease.right, a, b, now, useYawControl && yawReady, trim, true);
      leftDuty = drive.leftDuty;
      rightDuty = drive.rightDuty;
    }
    motor(0, leftDuty);
    // The right motor is mounted opposite to the left motor.
    motor(2, -rightDuty);
    motorsActive = leftDuty || rightDuty;
  }
  if (now - lastTelemetry >= telemetryPeriodMs && now - lastControl < 10) {
    lastTelemetry = now;
    telemetry(now);
  }
}
