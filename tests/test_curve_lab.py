import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'software' / 'ros'))
from curve_lab import CurveLab, CurveDrive


class CurveTests(unittest.TestCase):
    def test_bridge_duplicates_timeout_and_reset(self):
        drive = CurveDrive()
        sample = dict(left=0, right=0, observedAt=1000, curveReady=True)
        def step(now):
            return drive.step((144, 180), sample, (1., -1.), now)
        first = step(1000)
        self.assertNotEqual(first, (144, 180))
        self.assertTrue(all(0 < duty <= 180 for duty in first))
        self.assertEqual(step(1040), first)
        sample.update(left=180, right=-234, observedAt=1100)
        self.assertTrue(all(step(1100)))
        self.assertEqual(step(1251), (0, 0))
        sample.update(observedAt=1260)
        self.assertEqual(step(1260), (0, 0))
        drive.reset()
        self.assertEqual(step(1260), first)
        sample.update(observedAt=1360)
        self.assertEqual(step(1360), (0, 0))
        self.assertTrue(drive.failed)

    def test_exact_ratio_does_not_trigger_straight_correction(self):
        for left, right in [(140, 180), (180, 140), (108, 180)]:
            c = CurveLab()
            start = c.update((left, right), (0, 0), 0, (1, -1))
            for i in range(1, 21):
                counts = (round(left * 1.3 * i), round(-right * 1.3 * i) % 2**32)
                self.assertEqual(c.update((left, right), counts, i / 10, (1, -1)), start)

    def test_shortfall_and_excess(self):
        c = CurveLab()
        left, right = c.update((140, 180), (0, 0), 0, (1, -1))
        a, b = c.update((140, 180), (140, -260), .1, (1, -1))
        self.assertGreater(a, left)
        self.assertLess(b, right)
        self.assertLessEqual(a, 180)

    def test_invalid_or_stalled_interval_resets(self):
        for counts, t in [((0, -180), .1), ((9999, -180), .1), ((180, -180), .3), ((180, -180), 0)]:
            c = CurveLab()
            c.update((140, 180), (0, 0), 0, (1, -1))
            self.assertEqual(c.update((140, 180), counts, t, (1, -1)), (0, 0))
            self.assertIsNone(c.previous)

    def test_stop_and_unsupported_commands(self):
        for pair in [(0, 0), (-180, 180), (100, 180), (180, 181), (float('nan'), 180)]:
            self.assertEqual(CurveLab().update(pair, (0, 0), 0, (1, -1)), (0, 0))
