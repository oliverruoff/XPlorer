import json
import os
import unittest
from unittest.mock import patch
import xml.etree.ElementTree as ET

from world import rectangles, world
from ground_route import BACKUP, ROOMS, route


class GroundFloorTest(unittest.TestCase):
    def test_exact_occupancy(self):
        grid = json.loads(BACKUP.read_text(encoding='utf-8'))['grid']
        raster = [0]*len(grid['cells'])
        for x, y, w, h in rectangles(grid):
            for row in range(y, y+h):
                for col in range(x, x+w):
                    raster[row*grid['width']+col] += 1
        self.assertEqual(raster, [int(c >= 50) for c in grid['cells']])

    def test_world_and_targets(self):
        data = json.loads(BACKUP.read_text(encoding='utf-8'))
        goals = {a['name']: [a['arrival'][k] for k in ('x', 'y')]
                 for a in data['annotations'] if a['kind'] == 'room'}
        with patch.dict(os.environ, XPLORER_WORLD='Erdgeschoss_v1'):
            scene = ET.fromstring(world())
        pose = scene.findtext("world/model[@name='xplorer']/pose")
        self.assertEqual(list(map(float, pose.split()[:2])), goals['Büro'])
        link = scene.find("world/model[@name='Erdgeschoss_v1']/link")
        self.assertEqual(len(link.findall('collision')), len(link.findall('visual')))
        segments = route()
        self.assertEqual(len(segments), 2)
        for path, a, b in zip(segments, ROOMS, ROOMS[1:]):
            self.assertEqual(path[0], goals[a])
            self.assertEqual(path[-1], goals[b])

    def test_default_layout(self):
        with patch.dict(os.environ, XPLORER_WORLD='flat'):
            self.assertIn('name="partition_a"', world())
