// g++ -std=c++17 tests/wheel_pi.cpp -o /tmp/wheel_pi && /tmp/wheel_pi
#include <cassert>
#include "../firmware/esp32/include/drive.h"
#include "../firmware/esp32/include/wheel_pi.h"
#include "../firmware/esp32/include/yaw_control.h"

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

  YawControl yaw;
  int trim;
  for (int i = 0; i < 50; ++i) {
    assert(!yaw.update(90, 90, 0, 0, true, 80, 20, 0, trim));
  }
  for (int i = 0; i < 50; ++i) {
    assert(!yaw.update(0, 0, 0, 0, true, 80, 20, 0, trim));
  }
  assert(yaw.update(90, 90, 0, 0, true, 80, 20, 0, trim) && trim == 0);
  for (int i = 0; i < 20; ++i) {
    assert(yaw.update(90, 90, 0, 0, true, 1390, 20, 0, trim));
  }
  assert(trim > 0 && trim <= 38);
  assert(!yaw.update(90, 90, 0, 0, false, 0, 20, 0, trim) && trim == 0);
  assert(yaw.update(75, 120, 0, 0, true, 80, 20, 0, trim) && trim == 0);
  for (int i = 0; i < 20; ++i) {
    assert(yaw.update(75, 120, 0, 0, true, 80, 20, 0, trim));
  }
  assert(trim < 0 && trim >= -38);
  assert(!yaw.update(90, -90, 0, 0, true, 80, 20, 0, trim) && trim == 0);
  WheelDrive split;
  split.update(90, 90, 0, 0, 0, true, 16, true);
  assert(split.leftDuty > split.rightDuty);
  split.update(0, 0, 0, 0, 20, true, 16, true);
  assert(!split.leftDuty && !split.rightDuty);
  WheelDrive softStart;
  softStart.update(90, 90, 0, 0, 0, false, 0, true);
  const int initialDuty = softStart.left.duty;
  assert(initialDuty <= 60 && initialDuty > softStart.right.duty);
  softStart.update(90, 90, 0, 0, 20, false, 0, true);
  assert(softStart.left.duty == initialDuty + 4);
  softStart.update(90, 90, -1u, 1, 40, false, 0, true);
  assert(softStart.left.starting && softStart.right.starting);
  assert(softStart.left.duty <= initialDuty + 8);
  softStart.update(90, 90, -1u, 1, 60, false, 0, true);
  assert(softStart.left.duty == initialDuty + 12);
  softStart.update(90, 90, -15u, 15, 80, false, 0, true);
  assert(!softStart.left.starting && !softStart.right.starting);
  for (int dir : {-1, 1}) {
    WheelDrive launchSync;
    l = r = 90 * dir;
    launchSync.synchronize(l, r, 0, 0, 100, true);
    l = r = 90 * dir;
    launchSync.synchronize(l, r, uint32_t(-dir * 30), 0, 300, true);
    assert(launchSync.brake < -15.f && std::abs(r) < std::abs(l));
    l = r = 90 * dir;
    launchSync.synchronize(l, r, uint32_t(-dir * 30), 0, 1500, true);
    assert(launchSync.brake > -11.f && launchSync.brake < -10.f);
  }
}
