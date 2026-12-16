import json
from math import pi
import os
import unittest
from unittest.mock import patch
import xml.etree.ElementTree as ET

from crossing_report import CASE, ROOT, gap, report
from world import world


class CrossingTest(unittest.TestCase):
    def test_isolated_scenario(self):
        with patch.dict(os.environ, XPLORER_WORLD='Erdgeschoss_v1', XPLORER_CROSSING='1'):
            scene = ET.fromstring(world())
        walker = scene.find("world/model[@name='walker']")
        self.assertEqual(walker.findtext('plugin/topic'), '/walker')
        self.assertEqual(float(walker.findtext('link/collision/geometry/cylinder/radius')), CASE['radius'])
        with patch.dict(os.environ, XPLORER_WORLD='flat', XPLORER_CROSSING='1'):
            with self.assertRaises(ValueError):
                world()

    def test_gap_in_robot_frame(self):
        self.assertAlmostEqual(gap([0, 0, pi/2, 0, .265]), 0)
        self.assertAlmostEqual(gap([0, 0, 0, 0, .2895]), 0)
        self.assertLess(gap([0, 0, 0, -.30, 0]), 0)

    def test_report_rejects_overlap_missing_replan_and_gap(self):
        backup = json.loads((ROOT.parents[1]/'backups/maps/Erdgeschoss_v1.json').read_text())
        goal = next(a['arrival'] for a in backup['annotations'] if a['name'] == 'Wohnzimmer')
        x, y = CASE['walker']
        end = [x+CASE['velocity'][0], y+CASE['velocity'][1]]
        rows = [dict(t=t, truth=[*CASE['axle'], x, y]) for t in range(0, 3000, 100)]
        rows.append(dict(t=3000, truth=[goal['x']+.0665, goal['y'], 0, *end], done=True))
        self.assertFalse(report(rows)['passed'])
        rows[20]['events'] = [{'replan': [goal]}]
        self.assertTrue(report(rows)['passed'])
        rows[27]['truth'] = [*end, 0, *end]
        self.assertFalse(report(rows)['passed'])
        del rows[27]
        with self.assertRaises(ValueError):
            report(rows)
