"""Evaluate recorded model poses independently of XPlorer's navigation."""
import json
from math import cos, sin, hypot
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parent
CASE = json.loads((ROOT/'crossing.json').read_text())


def gap(truth):
    # Circle vs projected chassis, tires and rear skid from world.py.
    x, y, yaw, px, py = truth
    u = (px-x)*cos(yaw)+(py-y)*sin(yaw)
    v = (py-y)*cos(yaw)-(px-x)*sin(yaw)
    body = hypot(max(abs(u+.045)-.12, 0), max(abs(v)-.075, 0))
    wheels = hypot(max(abs(u)-.03425, 0), max(abs(abs(v)-.09)-.0095, 0))
    skid = hypot(u+.13, v)-.015
    return min(body, wheels, skid)-CASE['radius']


def report(rows):
    if not rows or rows[0]['t'] != 0 or any(not row.get('truth') for row in rows):
        raise ValueError('Missing crossing telemetry')
    if any(not 0 < b['t']-a['t'] <= 100 for a, b in zip(rows, rows[1:])):
        raise ValueError('Telemetry gap')
    start = CASE['startMs']
    x0, y0, h0 = CASE['axle']
    rx, ry, rh, sx, sy = rows[0]['truth']
    if (hypot(rx-x0, ry-y0) > .02 or abs(rh-h0) > .02 or
            hypot(sx-CASE['walker'][0], sy-CASE['walker'][1]) > .02):
        raise ValueError('Not a fresh crossing world')
    # Check that the walker actually reached the intended path.
    vx, vy = CASE['velocity']
    wx, wy = CASE['walker']
    seconds = CASE['durationMs']/1000
    x, y, yaw, px, py = rows[-1]['truth']
    if hypot(px-wx-vx*seconds, py-wy-vy*seconds) > .05:
        raise ValueError('Walker did not reach the crossing')
    plans = [row['t'] for row in rows if any('replan' in e for e in row.get('events', []))]
    after = [t for t in plans if t >= start]
    minimum = min(rows, key=lambda row: gap(row['truth']))
    backup = json.loads((ROOT.parents[1]/'backups/maps/Erdgeschoss_v1.json').read_text())
    goal = next(a['arrival'] for a in backup['annotations'] if a['name'] == 'Wohnzimmer')
    error = hypot(x-.0665*cos(yaw)-goal['x'], y-.0665*sin(yaw)-goal['y'])
    margin = gap(minimum['truth'])
    near_ms = sum(b['t']-a['t'] for a, b in zip(rows, rows[1:]) if a.get('near'))
    return dict(duration_ms=rows[-1]['t'], route_update_ms=plans, motion_pause_ms=near_ms,
                first_replan_after_start_ms=after[0]-start if after else None,
                minimum_gap_m=margin, closest_ms=minimum['t'], goal_error_m=error,
                controller_done=bool(rows[-1].get('done')),
                passed=bool(rows[-1].get('done') and after and margin > 0 and error <= .10))


if __name__ == '__main__':
    with open(sys.argv[1]) as file:
        result = report([json.loads(line) for line in file])
    print(json.dumps(result, indent=2))
    sys.exit(0 if result['passed'] else 1)
