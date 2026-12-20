#pragma once
#include <cmath>
#include <cstdint>
#include <cstdlib>

struct DriveLease {
  int left = 0;
  int right = 0;
  uint32_t refreshed = 0;
  bool active = false;
  static constexpr uint32_t timeoutMs = 220;
  static constexpr int limit = 180;

  void stop() { left = right = 0; active = false; }

  bool update(int l, int r, uint32_t now) {
    if (l < -limit || l > limit || r < -limit || r > limit) { stop(); return false; }
    left = l;
    right = r;
    refreshed = now;
    active = true;
    return true;
  }

  void tick(uint32_t now) {
    if (active && uint32_t(now - refreshed) >= timeoutMs) stop();
  }
};

inline bool parseDuty(const char* line, int& left, int& right, char opcode = 'D') {
  if (line[0] != opcode || line[1] != ' ') return false;
  char* end;
  const long l = std::strtol(line + 2, &end, 10);
  if (end == line + 2 || *end != ' ') return false;
  const char* next = end + 1;
  const long r = std::strtol(next, &end, 10);
  if (end == next || *end || l < -DriveLease::limit || l > DriveLease::limit ||
      r < -DriveLease::limit || r > DriveLease::limit) return false;
  left = int(l);
  right = int(r);
  return true;
}
