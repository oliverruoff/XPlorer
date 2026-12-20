// g++ -std=c++17 tests/wheel_pi.cpp -o /tmp/wheel_pi && /tmp/wheel_pi
#include <cassert>
#include "../firmware/esp32/include/drive.h"
#include "../firmware/esp32/include/wheel_pi.h"

int main() {
  int l, r;
  assert(parseDuty("V 108 -180", l, r, 'V'));
  assert(!parseDuty("D 108 -180", l, r, 'V'));
  assert(!parseDuty("V 181 0", l, r, 'V'));
  WheelDrive d;
  d.update(120, 120, 0, 0, 0);
  assert(d.left.duty == 138 && d.right.duty == 97);
  d.update(120, 120, -40u, 16, 20);
  assert(d.left.duty == 150 && d.right.duty < 96);
  d.update(-120, 180, -80u, 32, 40);
  assert(d.left.duty == -138 && d.right.duty > 96);
  d.update(-120, 0, -80u, 4, 60);
  assert(d.left.duty == -137 && !d.right.duty);
  for (int t = 80; t <= 380; t += 20) d.update(-120, 0, -80u, 4, t);
  assert(d.fault && !d.left.duty && !d.right.duty);
  d.update(180, 180, 0, 0, 400);
  assert(d.fault && !d.left.duty && !d.right.duty);
  d.update(0, 0, 0, 0, 420);
  assert(!d.fault);
  DriveLease lease;
  lease.update(144, 108, 0xfffffff0u);
  d.update(144, 108, 0, 0, 0xfffffff0u);
  d.update(144, 108, -25u, 34, 4);
  assert(!d.fault && d.left.duty > 0 && d.right.duty > 0);
  lease.tick(204);
  d.update(lease.left, lease.right, 0, 0, 204);
  assert(!d.left.duty && !d.right.duty);
}
