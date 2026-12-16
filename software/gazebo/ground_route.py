"""Plan the ground-floor demo on the backup, not on simulated sensor data."""
import heapq
import json
from math import hypot
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw
from scipy.ndimage import distance_transform_edt

BACKUP = Path(__file__).resolve().parents[2] / 'backups/maps/Erdgeschoss_v1.json'
ROOMS = ('Büro', 'Wohnzimmer', 'Küche')


def route():
    data = json.loads(BACKUP.read_text(encoding='utf-8'))
    grid = data['grid']
    r = grid['resolution']
    origin = np.array([grid['origin'][k] for k in ('x', 'y')])
    cells = np.array(grid['cells']).reshape(grid['height'], grid['width'])
    free = Image.fromarray((cells == 0).astype('uint8'))
    goals = {}
    for a in data['annotations']:
        if a['kind'] == 'keep-out':
            points = [tuple((np.array([v['x'], v['y']])-origin)/r) for v in a['vertices']]
            ImageDraw.Draw(free).polygon(points, fill=0)
        elif a['kind'] == 'room':
            goals[a['name']] = np.array([a['arrival'][k] for k in ('x', 'y')])
    clearance = distance_transform_edt(free)*r
    return [segment(goals[a], goals[b], origin, r, clearance)
            for a, b in zip(ROOMS, ROOMS[1:])]


def segment(start, goal, origin, r, clearance):
    """Dijkstra with a soft cost for narrow passages and a hard clearance floor."""
    def cell(p):
        return tuple(np.floor((p-origin)/r).astype(int))

    source, target = cell(start), cell(goal)
    queue = [(0., source)]
    costs, previous = {source: 0.}, {}
    while queue:
        cost, u = heapq.heappop(queue)
        if cost > costs[u]:
            continue
        if u == target:
            break
        for dx in (-1, 0, 1):
            for dy in (-1, 0, 1):
                x, y = v = u[0]+dx, u[1]+dy
                if not (0 <= x < clearance.shape[1] and 0 <= y < clearance.shape[0]):
                    continue
                distance = clearance[y, x]
                if distance < .215:
                    continue
                new = cost + hypot(dx, dy)*(1+10*max(0., .5-distance)**2)
                if new < costs.get(v, float('inf')):
                    costs[v], previous[v] = new, u
                    heapq.heappush(queue, (new, v))
    else:
        raise ValueError('No route to room')
    path = [target]
    while path[-1] != source:
        path.append(previous[path[-1]])
    points = origin + (np.array(path[::-1])+.5)*r
    points[0], points[-1] = start, goal
    for _ in range(12):
        points[1:-1] = .25*points[:-2]+.5*points[1:-1]+.25*points[2:]
    if any(clearance[cell(p)[::-1]] < .215 for p in points):
        raise ValueError('Smoothing violated clearance')
    return points.tolist()


if __name__ == '__main__':
    print(json.dumps(route()))
