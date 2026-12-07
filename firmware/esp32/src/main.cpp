#include <Arduino.h>
#include <Wire.h>
#include "drive.h"

namespace {
constexpr int motorPins[] = {25, 26, 27, 14};
constexpr int leftA = 32, leftB = 33, rightA = 34, rightB = 35;
constexpr int imuAddress = 0x68, powerAddress = 0x40;
constexpr int direction[] = {0, -1, 1, 0, 1, 0, 0, -1, -1, 0, 0, 1, 0, 1, -1, 0};
#ifdef XPLORER_LEFT_MOTOR_TEST
constexpr bool leftOutputEnabled = true;
#else
constexpr bool leftOutputEnabled = false;
#endif
portMUX_TYPE encoderLock = portMUX_INITIALIZER_UNLOCKED;
volatile uint32_t leftTicks = 0, rightTicks = 0;
volatile uint8_t leftState = 0, rightState = 0;
DriveLease lease;
char line[32];
size_t length = 0;
bool discard = false;
uint32_t lastTelemetry = 0;

void IRAM_ATTR encoder(volatile uint32_t& ticks, volatile uint8_t& last, int a, int b) {
  const uint8_t current = (digitalRead(a) << 1) | digitalRead(b);
  portENTER_CRITICAL_ISR(&encoderLock);
  ticks += direction[(last << 2) | current];
  last = current;
  portEXIT_CRITICAL_ISR(&encoderLock);
}
void IRAM_ATTR leftInterrupt() { encoder(leftTicks, leftState, leftA, leftB); }
void IRAM_ATTR rightInterrupt() { encoder(rightTicks, rightState, rightA, rightB); }

void motor(int channel, int duty) {
  const int inactive = channel + (duty >= 0 ? 1 : 0);
  const int active = channel + (duty >= 0 ? 0 : 1);
  ledcWrite(inactive, 0);
  ledcWrite(active, leftOutputEnabled && channel == 0 ? abs(duty) : 0);
}

bool readRegisters(int address, int reg, uint8_t* data, uint8_t size) {
  Wire.beginTransmission(address);
  Wire.write(reg);
  if (Wire.endTransmission(false) != 0 || Wire.requestFrom(uint8_t(address), size) != size) return false;
  for (uint8_t i = 0; i < size; i++) data[i] = Wire.read();
  return true;
}
int16_t signedWord(const uint8_t* data) { return int16_t((uint16_t(data[0]) << 8) | data[1]); }

void telemetry() {
  uint32_t left, right;
  portENTER_CRITICAL(&encoderLock);
  left = leftTicks;
  right = rightTicks;
  portEXIT_CRITICAL(&encoderLock);
  uint8_t imu[14], bus[2], shunt[2];
  const bool imuOk = readRegisters(imuAddress, 0x3b, imu, sizeof imu);
  const bool powerOk = readRegisters(powerAddress, 2, bus, 2) && readRegisters(powerAddress, 1, shunt, 2);
  Serial.printf("T %lu %lu %d %d %d %d %d %d %.4f %.4f %d\n",
    static_cast<unsigned long>(left), static_cast<unsigned long>(right), imuOk, powerOk,
    imuOk ? signedWord(imu) : 0, imuOk ? signedWord(imu + 2) : 0,
    imuOk ? signedWord(imu + 4) : 0, imuOk ? signedWord(imu + 12) : 0,
    powerOk ? uint16_t(signedWord(bus)) * .00125 : 0.0,
    powerOk ? signedWord(shunt) * .00125 : 0.0, !leftOutputEnabled);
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
  if (leftOutputEnabled && !discard && parseDuty(line, left, right) && right == 0) lease.update(left, 0, millis());
  else lease.stop();
  length = 0;
  discard = false;
}
}

void setup() {
  for (int i = 0; i < 4; i++) {
    pinMode(motorPins[i], OUTPUT);
    digitalWrite(motorPins[i], LOW);
    ledcSetup(i, 16000, 8);
    ledcAttachPin(motorPins[i], i);
    ledcWrite(i, 0);
  }
  pinMode(leftA, INPUT_PULLUP);
  pinMode(leftB, INPUT_PULLUP);
  pinMode(rightA, INPUT);
  pinMode(rightB, INPUT);
  leftState = (digitalRead(leftA) << 1) | digitalRead(leftB);
  rightState = (digitalRead(rightA) << 1) | digitalRead(rightB);
  attachInterrupt(leftA, leftInterrupt, CHANGE);
  attachInterrupt(leftB, leftInterrupt, CHANGE);
  attachInterrupt(rightA, rightInterrupt, CHANGE);
  attachInterrupt(rightB, rightInterrupt, CHANGE);
  Wire.begin(21, 22);
  Wire.setTimeOut(10);
  Wire.beginTransmission(imuAddress);
  Wire.write(0x6b);
  Wire.write(0);
  Wire.endTransmission();
  Serial.begin(115200);
}

void loop() {
  for (int budget = 32; budget && Serial.available(); budget--) consume(char(Serial.read()));
  const uint32_t now = millis();
  lease.tick(now);
  motor(0, lease.left);
  motor(2, lease.right);
  if (now - lastTelemetry >= 100 && Serial.availableForWrite() >= 96) {
    lastTelemetry = now;
    telemetry();
  }
}
