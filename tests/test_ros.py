import json
import math
import os
import socket
import struct
import tempfile
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'software' / 'ros'))
from docking import DockApproach, Observation
from drive_balance import DriveBalance, controller_duties
from ld19 import Decoder, crc8
from lidar_mask import POLE_CENTERS, POLE_RADIUS, PoleMask, ScanBins
from odometry import WheelOdometry, counter_delta
from relocalization import stationary_match
from supervisor import Supervisor


class RoboticsTests(unittest.TestCase):
    def test_installed_controller_accepts_both_directions_and_feedback(self):
        for direction in (1, -1):
            for profile, launch in ((108, (138, 96)), (144, (146, 108)), (180, (150, 150))):
                balance = DriveBalance()
                command = direction * profile
                initial = balance.output(command, command, 0)
                self.assertEqual(initial, tuple(direction * value for value in launch))
                balance.observe((0, 0), .1, initial, (1., -1.))
                balance.observe((direction, -direction), .2, initial, (1., -1.))
                for pair in (initial, balance.output(command, command, .21)):
                    self.assertTrue(all(0 < direction * duty <= 150 for duty in pair))
        self.assertEqual(controller_duties(180, 108), (150, 90))
        self.assertEqual(controller_duties(-108, -180), (-90, -150))
        self.assertEqual(controller_duties(-132, 132), (-132, 132))
        self.assertEqual(controller_duties(0, 0), (0, 0))

    def test_drive_balance_trims_faster_wheel_and_resets_on_stop_or_turn(self):
        scales = (1., -1.)
        for direction in (1, -1):
            balance = DriveBalance()
            duty = 108 * direction
            initial = (138 * direction, 96 * direction)
            self.assertEqual(balance.output(duty, duty, 0), initial)
            balance.observe((0, 0), .1, initial, scales)
            balance.observe((70 * direction, (-140 * direction) % 2**32), .2, initial, scales)
            left, right = balance.output(duty, duty, .21)
            self.assertGreater(abs(left), abs(initial[0]))
            self.assertLess(abs(right), abs(initial[1]))
            self.assertEqual(balance.output(duty, duty, .5), initial)
            self.assertEqual(balance.output(0, 0, .51), (0, 0))
            self.assertEqual(balance.output(duty, -duty, .6), (duty, -duty))
            self.assertEqual(balance.output(duty, duty, .7), initial)

    def test_balance_tracks_launch_and_keeps_error_across_a_missed_tick(self):
        scales = (.0000864, -.000084)
        balance = DriveBalance()
        balance.observe((0, 0), 20., (0, 0), scales, 1.)
        initial = balance.output(108, 108, 1.01)
        balance.observe((150, -100), 20.1, initial, scales, 1.18)
        corrected = balance.output(108, 108, 1.19)
        self.assertLess(corrected[0], initial[0])
        lead = balance.travel_difference
        self.assertGreater(lead, 50)
        # Two samples received together, 100 ms apart on the controller.
        balance.observe((230, -100), 20.2, corrected, scales, 1.19)
        reduced = balance.output(108, 108, 1.2)
        self.assertGreater(balance.travel_difference, lead)
        self.assertLess(reduced[0], corrected[0])
        self.assertEqual(reduced[1], corrected[1])
        self.assertEqual(balance.output(108, 108, 1.5), initial)
        self.assertEqual(balance.travel_difference, 0)

    def test_straight_metre_with_unequal_motor_response(self):
        # Synthetic load, 100 ms encoder period and the installed calibration.
        for direction in (1, -1):
            for gains in ((1.4, .75), (.65, 1.15)):
                wheels = WheelOdometry(.0000864, -.000084, .18)
                balance = DriveBalance()
                command = 108 * direction
                wheels.update((0, 0), 0.)
                balance.observe((0, 0), 0., (0, 0), wheels.scale)
                counts = [0., 0.]
                speeds = [0., 0.]
                for i in range(150):
                    duties = balance.output(command, command, i / 10)
                    for j, base in enumerate((132, 90)):
                        self.assertTrue(0 < direction * duties[j] <= 150)
                        target = max(0, 1260 + (abs(duties[j]) - base) * 12) * gains[j]
                        speeds[j] = .35 * speeds[j] + .65 * target
                        counts[j] += direction * (1 if j == 0 else -1) * speeds[j] / 10
                    sample = tuple(map(round, counts))
                    wheels.update(sample, (i + 1) / 10)
                    balance.observe(sample, (i + 1) / 10, duties, wheels.scale)
                    self.assertLess(abs(wheels.yaw), .10)
                    self.assertLess(abs(wheels.y), .03)
                    if direction * wheels.x >= .99:
                        break
                self.assertAlmostEqual(wheels.x, direction, delta=.02)

    @unittest.skipUnless(os.name == 'posix', 'Unix socket permissions require Linux')
    def test_local_api_recovers_stale_socket_and_preserves_live_server(self):
        from local_api import serve

        with tempfile.TemporaryDirectory() as directory:
            path = str(Path(directory) / 'robot.sock')
            with socket.socket(socket.AF_UNIX) as stale:
                stale.bind(path)
            server = serve(path, lambda: {})
            try:
                with self.assertRaises(BlockingIOError):
                    serve(path, lambda: {})
                with socket.socket(socket.AF_UNIX) as client:
                    client.settimeout(2)
                    client.connect(path)
                    client.sendall(b'GET /state HTTP/1.0\r\n\r\n')
                    with client.makefile('rb') as response:
                        self.assertTrue(response.read().endswith(b'{}'))
            finally:
                server.shutdown()
                os.unlink(path)
                server.server_close()

    def test_curve_endpoint_never_falls_back_to_raw_pwm(self):
        from local_api import serve
        calls = []
        def raw(l, r):
            calls.append('raw')
            return True
        def curve(l, r):
            calls.append((l, r))
            return True
        with tempfile.TemporaryDirectory() as directory:
            for i, handler in enumerate((None, curve)):
                path = str(Path(directory) / f'robot{i}.sock')
                server = serve(path, lambda: {}, raw, curve_drive=handler)
                try:
                    with socket.socket(socket.AF_UNIX) as client:
                        client.settimeout(2)
                        client.connect(path)
                        client.sendall(b'POST /curve-drive HTTP/1.0\r\nContent-Length: 7\r\n\r\n144 180')
                        with client.makefile('rb') as response:
                            self.assertIn(b'204' if handler else b'404', response.read().splitlines()[0])
                finally:
                    server.shutdown()
                    server.server_close()
        self.assertEqual(calls, [(144, 180)])

    @unittest.skipIf(os.name == 'nt', 'ROS bridge uses Unix socket locks')
    def test_dock_endpoint_never_falls_back_to_manual_or_curve_drive(self):
        from local_api import serve
        calls = []

        def unexpected(*args):
            calls.append('unexpected')
            return False

        def dock(left, right):
            calls.append((left, right))
            return True

        with tempfile.TemporaryDirectory() as directory:
            for i, handler in enumerate((None, dock)):
                path = str(Path(directory) / f'dock{i}.sock')
                server = serve(path, lambda: {}, unexpected, curve_drive=unexpected, dock_drive=handler)
                try:
                    with socket.socket(socket.AF_UNIX) as client:
                        client.settimeout(2)
                        client.connect(path)
                        client.sendall(b'POST /dock-drive HTTP/1.0\r\nContent-Length: 7\r\n\r\n-45 -48')
                        with client.makefile('rb') as response:
                            self.assertIn(b'204' if handler else b'404', response.read().splitlines()[0])
                finally:
                    server.shutdown()
                    server.server_close()
        self.assertEqual(calls, [(-45, -48)])

    def test_poles_match_the_viewer_mesh_at_scan_height(self):
        viewer = Path(__file__).resolve().parents[1] / 'docs/assembly/XPlorer-Konstruktionsverzeichnis.html'
        data = viewer.read_text(encoding='utf-8').split('window.XPLORER_STEP=', 1)[1].lstrip()
        solids, _ = json.JSONDecoder().raw_decode(data)
        poles = [solid for solid in solids if solid['name'].startswith('pole ')]
        self.assertEqual(len(poles), 4)
        for solid, (forward, left) in zip(poles, POLE_CENTERS):
            vertices = list(zip(*[iter(solid['p'])]*3))
            section = []
            for triangle in zip(*[iter(solid['i'])]*3):
                for i, j in zip(triangle, triangle[1:] + triangle[:1]):
                    a, b = vertices[i], vertices[j]
                    if (a[2] < 173.75) == (b[2] < 173.75):
                        continue
                    t = (173.75-a[2]) / (b[2]-a[2])
                    section.append(tuple(a[k]+t*(b[k]-a[k]) for k in range(2)))
            x, y = [(min(axis)+max(axis))/2 for axis in zip(*section)]
            radius = max(math.hypot(a-x, b-y) for a, b in section)
            self.assertAlmostEqual(x/1000, left, places=7)
            self.assertAlmostEqual(-y/1000, forward, places=7)
            self.assertAlmostEqual(radius/1000, POLE_RADIUS, places=7)

    def test_lidar_mask_removes_self_returns_and_preserves_nearer_hits(self):
        mask = PoleMask()
        for x, y in POLE_CENTERS:
            angle = math.atan2(y, x)
            distance = math.hypot(x, y)-POLE_RADIUS
            self.assertTrue(math.isnan(mask.filter(angle, distance)))
            self.assertTrue(math.isnan(mask.filter(angle, math.inf)))
            self.assertTrue(math.isnan(mask.filter(angle, 2.)))
            self.assertEqual(mask.filter(angle, distance-.025), distance-.025)
        self.assertEqual(mask.filter(0., .1), .1)
        self.assertEqual(mask.filter(math.pi, 2.), 2.)

    def test_lidar_mask_transforms_mount_and_keeps_raw_scan(self):
        mount = PoleMask.from_transform('0.12,0,0.17,1.57079632679,0,0', '-.104,-.002')
        x, y = POLE_CENTERS[0]
        x, y = x+.104, y+.002
        angle = math.atan2(y,x)-math.pi/2
        distance = math.hypot(x,y)-POLE_RADIUS
        samples = ScanBins(mount)
        degrees = (-math.degrees(angle)) % 360
        samples.add(degrees, distance, 100)
        index = round((180-degrees) % 360) % 360
        self.assertEqual(samples.raw_scan()[index], (distance, 100.))
        self.assertTrue(math.isnan(samples.filtered_scan()[index][0]))
        samples.add(degrees, distance-.025, 60)
        samples.add(degrees, distance, 100)
        self.assertEqual(samples.filtered_scan()[index], (distance-.025, 60.))
        samples.clear()
        self.assertTrue(math.isnan(samples.filtered_scan()[index][0]))
        with self.assertRaises(ValueError):
            PoleMask.from_transform('0,0,0,0,0.3,0')

    def test_installed_tray_shadows_and_one_degree_buffer(self):
        samples = ScanBins(PoleMask.from_transform('-.0665,0,.15775,-1.53589,0,0'))
        for lo, hi in [(16,34), (148,166), (220,234), (309,322)]:
            for i in range(lo, hi+1):
                self.assertTrue(math.isnan(samples.filtered_scan()[i][0]))
                for distance in (.170, .219, 3.):
                    samples.add((180-i) % 360, distance, 99)
                    self.assertEqual(samples.raw_scan()[i], (distance, 99.))
                    self.assertTrue(math.isnan(samples.filtered_scan()[i][0]))
            for i in (lo-1, hi+1):
                samples.add((180-i) % 360, .25, 99)
                self.assertEqual(samples.filtered_scan()[i], (.25, 99.))
        self.assertFalse(PoleMask().tray_bins)

    def test_rear_echo_confirmation_uses_distinct_revolutions(self):
        bins = ScanBins(PoleMask(yaw=-1.53589))
        def frame(hits):
            bins.clear()
            for i, d, strength in [(107, 2., 200), (111, 2., 200), *hits]:
                bins.add((180-i) % 360, d, strength)
            return bins.filtered_scan()
        frame([])
        frame([])
        self.assertTrue(math.isnan(frame([(109,.18,80)])[109][0]))
        self.assertTrue(math.isnan(bins.filtered_scan()[109][0]))
        self.assertEqual(bins.raw_scan()[109], (.18,80.))
        self.assertTrue(math.isnan(frame([(110,.185,85)])[110][0]))
        self.assertEqual(frame([(109,.178,78)])[109][0], .178)
        self.assertTrue(math.isnan(frame([(109,.205,80)])[109][0]))
        self.assertEqual(frame([(109,.17,190)])[109][0], .17)
        self.assertEqual(frame([(109,.17,80),(111,.17,80)])[109][0], .17)
        self.assertEqual(frame([(268,.18,80)])[268][0], .18)
        self.assertTrue(math.isnan(frame([(118,2.,200),(119,.187,90),(120,2.,200)])[119][0]))

    def test_front_spike_requires_isolation_and_previous_clear_frame(self):
        bins = ScanBins(PoleMask(yaw=-1.53589))
        def frame(hits):
            bins.clear()
            for i in range(257,261):
                bins.add((180-i) % 360, *hits.get(i, (4.,190)))
            return bins.filtered_scan()
        frame({})
        frame({})
        self.assertTrue(math.isnan(frame({258:(.172,80)})[258][0]))
        self.assertEqual(frame({259:(.19,75)})[259][0], .19)
        frame({})
        frame({})
        self.assertTrue(math.isnan(frame({258:(.19,80)})[258][0]))
        self.assertEqual(frame({258:(.18,80)})[258][0], .18)
        for hits in [{258:(.17,160)}, {258:(.17,80),259:(.18,80)},
                     {258:(.17,80),257:(.38,90)}, {258:(.25,80)}]:
            frame({})
            self.assertEqual(frame(hits)[258][0], hits[258][0])

    def test_front_lip_spikes_and_real_targets(self):
        bins = ScanBins(PoleMask(yaw=-1.53589))
        def frame(hits):
            bins.clear()
            for i in range(264,269):
                bins.add((180-i) % 360, *hits.get(i, (5.,190)))
            return bins.filtered_scan()
        frame({})
        frame({})
        for d in (.06, .08, .04, .264, .06, .16):
            self.assertTrue(math.isnan(frame({266:(d,74)})[266][0]))
        self.assertTrue(math.isnan(frame({267:(.176,80)})[267][0]))
        self.assertTrue(math.isnan(frame({267:(.173,80)})[267][0]))
        self.assertAlmostEqual(frame({267:(.171,80)})[267][0], .171)
        for hits in [{266:(.18,180)}, {266:(.18,75),267:(.19,70)},
                     {266:(.28,70)}, {266:(.18,70),264:(.4,80)}]:
            frame({})
            self.assertEqual(frame(hits)[266][0], hits[266][0])

    def test_lidar_cutoff_all_angles_and_duplicate_returns(self):
        for mask in (PoleMask(), PoleMask(yaw=-1.53589)):
            bins = ScanBins(mask)
            for distance in (0., .001, .150, .169):
                bins.clear()
                for angle in range(360):
                    bins.add(angle, distance, 255)
                for scan in (bins.raw_scan(), bins.filtered_scan()):
                    self.assertTrue(all(math.isnan(d) and power == 0 for d, power in scan))
            bins.add(0, .170, 90)
            bins.add(0, .169, 255)
            for scan in (bins.raw_scan(), bins.filtered_scan()):
                self.assertEqual(scan[180], (.170, 90.))

    def test_fragmented_frame_and_crc_resync(self):
        frame = bytearray(b'\x54\x2c')
        frame.extend(struct.pack('<HH', 3600, 35900))
        frame.extend(struct.pack('<HB', 1500, 99) * 12)
        frame.extend(struct.pack('<HH', 100, 0))
        frame.append(crc8(frame))
        invalid = frame.copy()
        invalid[12] ^= 1
        decoder = Decoder()
        self.assertEqual(list(decoder.feed(b'noise' + invalid + frame[:13])), [])
        samples = list(decoder.feed(frame[13:]))
        self.assertEqual(len(samples), 12)
        self.assertEqual(samples[0], (359., 1.5, 99))
        self.assertEqual(samples[-1], (1., 1.5, 99))

    def test_encoder_wrap_and_calibrated_travel(self):
        self.assertEqual(counter_delta(0xffffffff, 2), 3)
        self.assertEqual(counter_delta(2, 0xffffffff), -3)
        wheel = WheelOdometry(.001, -.001, .2)
        self.assertIsNone(wheel.update((0, 0), 1.))
        x, y, yaw, _, _ = wheel.update((10, 0xfffffff6), 1.1)
        self.assertAlmostEqual(x, .01)
        self.assertAlmostEqual(y, 0.)
        self.assertAlmostEqual(yaw, 0.)

    def test_dock_needs_new_electrical_confirmation_samples(self):
        dock = DockApproach(1.)
        self.assertEqual(dock.step(Observation(.01, 0., False, True, 1.1, 1.1))[0], 'waiting for charge')
        sample = Observation(.01, 0., True, True, 1.2, 1.2)
        for _ in range(5):
            self.assertEqual(dock.step(sample), ('confirming', 0., 0.))
        self.assertEqual(dock.step(Observation(None, None, True, True, 1.3, 1.3))[0], 'confirming')
        self.assertEqual(dock.step(Observation(None, None, True, True, 1.4, 1.4)), ('completed', 0., 0.))
        stale = DockApproach(1.)
        self.assertEqual(stale.step(Observation(.2, 0., False, True, 1.6, 1.2)), ('blocked', 0., 0.))

    def test_expiry_and_missing_dropoff_stop_independently(self):
        supervisor = Supervisor()
        self.assertTrue(supervisor.update('manual', .1, 0, 1))
        self.assertFalse(supervisor.update('auto', .1, 0, 1.1))
        self.assertEqual(supervisor.output(1.11, True, True, True, True), (.1, 0))
        self.assertEqual(supervisor.output(1.12, True, True, False, True), (0, 0))
        self.assertTrue(supervisor.update('auto', .1, 0, 2))
        self.assertEqual(supervisor.output(2.2, True, True, True, True), (0, 0))
        self.assertFalse(supervisor.update('auto', float('nan'), 0, 3))

    def test_identical_floors_are_ambiguous(self):
        grid = dict(width=5, height=5, resolution=1, origin=dict(x=0,y=0), cells=[0]*25)
        grid['cells'][4] = 100
        scan = [(3., 0.)] * 30
        candidate = (1.5,.5,0.)
        maps = {'ground':grid,'upstairs':grid}
        self.assertIsNone(stationary_match(maps, [(name,candidate) for name in maps], [scan]*3, threshold=.8, margin=.1))
        self.assertEqual(stationary_match(maps, [('ground',candidate)], [scan]*3, threshold=.8, margin=.1), ('ground',candidate))


if __name__ == '__main__':
    unittest.main()
