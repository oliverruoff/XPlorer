"""Stationary scan scoring against active occupancy grids.

The caller supplies pose hypotheses, independent observations and calibrated
scan endpoints in the base frame. No recovery motion is generated here.
"""
from math import cos, floor, hypot, sin


def score(grid, pose, scan):
    x, y, yaw = pose
    width, height = grid['width'], grid['height']
    scale = grid['resolution']
    origin = grid['origin']
    cells = grid['cells']
    col = floor((x-origin['x'])/scale)
    row = floor((y-origin['y'])/scale)
    if not (0 <= col < width and 0 <= row < height and cells[row*width+col] == 0):
        return 0.
    c, s = cos(yaw), sin(yaw)
    hits = 0.
    for sx, sy in scan:
        px = floor((x+c*sx-s*sy-origin['x'])/scale)
        py = floor((y+s*sx+c*sy-origin['y'])/scale)
        if 0 <= px < width and 0 <= py < height and cells[py*width+px] >= 65:
            hits += 1
        elif any(
            0 <= px+dx < width and 0 <= py+dy < height and cells[(py+dy)*width+px+dx] >= 65
            for dx, dy in ((-1, 0), (1, 0), (0, -1), (0, 1))
        ):
            hits += .45
    return hits / len(scan) if scan else 0.


def stationary_match(maps, hypotheses, scans, *, threshold, margin, min_points=30):
    """Return a verified hypothesis only when independent scan winners agree."""
    from math import atan2
    hypotheses = list(hypotheses)
    winners = []
    for scan in scans:
        if len(scan) < min_points:
            return None
        ranked = sorted(
            ((score(maps[label], pose, scan), label, pose) for label, pose in hypotheses),
            reverse=True,
        )
        if not ranked or ranked[0][0] < threshold:
            return None
        best, label, pose = ranked[0]
        def distinct(other_label, other_pose):
            delta = other_pose[2]-pose[2]
            return (other_label != label or hypot(other_pose[0]-pose[0], other_pose[1]-pose[1]) > .25
                    or abs(atan2(sin(delta), cos(delta))) > .20)
        if any(best-quality < margin and distinct(floor_name, p) for quality, floor_name, p in ranked[1:]):
            return None
        if any(distinct(previous_label, previous_pose) for previous_label, previous_pose in winners):
            return None
        winners.append((label, pose))
    return winners[-1] if len(winners) >= 3 else None
