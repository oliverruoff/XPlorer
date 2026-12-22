// g++ -std=c++17 tests/wheel_pi.cpp -o /tmp/wheel_pi && /tmp/wheel_pi
#include <cassert>
#include "../firmware/esp32/include/drive.h"
#include "../firmware/esp32/include/wheel_pi.h"

int main() {
  int l, r;
  assert(parseDuty("V 108 -180", l, r, 'V'));
  assert(!parseDuty("D 108 -180", l, r, 'V'));
  assert(!parseDuty("V 181 0", l, r, 'V'));
  for (int dir : {-1, 1}) {
    WheelDrive sync;
    int a = 85 * dir, b = a;
    sync.synchronize(a,b,0xfffffff0u,0xfffffff0u);
    assert(a == b);
    sync.synchronize(a,b,0xfffffff0u - 100 * dir,0xfffffff0u + 120 * dir);
    assert(std::abs(a) < 85 && b == 90 * dir && std::abs(a-b) <= 40);
    a = b = 85 * dir;
    sync.synchronize(a,b,0xfffffff0u - 360 * dir,0xfffffff0u + 350 * dir);
    assert(a == b);
    b = 60 * dir;
    sync.synchronize(a,b,1,1);
    assert(a == 85 * dir && b == 60 * dir);
    a = b = 180 * dir;
    sync.synchronize(a,b,1,1);
    sync.synchronize(a,b,1 - 200 * dir,1 + 100 * dir);
    assert(a == 180 * dir && b == 156 * dir);
  }
  WheelDrive d;
  d.update(120, 120, 0, 0, 0);
  assert(d.left.duty == 85 && d.right.duty == 90);
  d.update(120, 120, -40u, 16, 20);
  assert(d.left.duty > 63 && d.right.duty < 68);
  d.update(-120, 180, -80u, 32, 40);
  assert(d.left.duty == -85 && d.right.duty > 68);
  d.update(-120, 0, -80u, 4, 60);
  assert(d.left.duty == -62 && !d.right.duty);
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
