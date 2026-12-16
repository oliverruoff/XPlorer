"""Simulation-only ROS adapter. The Node controller never receives model poses."""
import json
import math
import os
from pathlib import Path
import select
import subprocess
import sys
import time

import rclpy
from geometry_msgs.msg import Twist
from nav_msgs.msg import Odometry
from sensor_msgs.msg import LaserScan
from tf2_msgs.msg import TFMessage

ROOT = Path(__file__).resolve().parent
CASE = json.loads((ROOT / 'crossing.json').read_text())


def stamp(msg):
    s = msg.header.stamp
    return round(s.sec*1000 + s.nanosec/1e6)


def yaw(q):
    return math.atan2(2*(q.w*q.z+q.x*q.y), 1-2*(q.y*q.y+q.z*q.z))


def scan_sample(msg):
    bins = [None]*360
    for i, value in enumerate(msg.ranges):
        if math.isfinite(value) and msg.range_min <= value <= msg.range_max:
            j = round(math.degrees(msg.angle_min+i*msg.angle_increment)+180) % 360
            bins[j] = min(value, bins[j] or math.inf)
    return dict(observedAt=stamp(msg), yaw=-1.53589, ranges=bins)


class Bridge:
    def __init__(self, node, proc):
        self.proc = proc
        self.scan = self.start = self.truth = None
        self.last = time.monotonic()
        self.pub = node.create_publisher(Twist, '/xplorer_sim/cmd_vel', 1)
        self.walker = None
        if os.getenv('XPLORER_CROSSING') == '1':
            self.walker = node.create_publisher(Twist, '/walker', 1)
            node.create_subscription(TFMessage, '/world/flat/dynamic_pose/info', self.measure, 1)
        node.create_subscription(LaserScan, '/mapping_scan', self.laser, 1)
        node.create_subscription(Odometry, '/odom', self.tick, 1)

    def laser(self, msg):
        self.scan = scan_sample(msg)

    def measure(self, msg):
        # Diagnostic only. In this world the first two models are robot, walker.
        robot, person = [m.transform for m in msg.transforms[:2]]
        p, q = robot.translation, person.translation
        self.truth = [p.x, p.y, yaw(robot.rotation), q.x, q.y]

    def tick(self, msg):
        if self.scan is None or not self.pub.get_subscription_count():
            return
        if self.walker and (not self.walker.get_subscription_count() or self.truth is None):
            return
        now = stamp(msg)
        if self.start is None:
            self.start = now
        t = now-self.start
        p = msg.pose.pose
        pose = dict(x=p.position.x, y=p.position.y, yaw=yaw(p.orientation), track=.18,
                    segment='gazebo', calibrated=True)
        frame = dict(t=t, scan=self.scan, wheels=dict(observedAt=now, pose=pose))
        self.proc.stdin.write(json.dumps(frame, allow_nan=False)+'\n')
        self.proc.stdin.flush()
        if not select.select([self.proc.stdout], [], [], 3)[0]:
            raise TimeoutError('Controller timeout')
        result = json.loads(self.proc.stdout.readline())
        print(json.dumps(dict(**result, truth=self.truth, front=self.scan['ranges'][268])), flush=True)
        if 'error' in result:
            raise RuntimeError(result['error'])
        if result.get('done'):
            raise SystemExit(0)
        cmd = Twist()
        cmd.linear.x, cmd.angular.z = float(result['v']), float(result['w'])
        self.pub.publish(cmd)
        if self.walker:
            motion = Twist()
            if 0 <= t-CASE['startMs'] < CASE['durationMs']:
                motion.linear.x, motion.linear.y = CASE['velocity']
            self.walker.publish(motion)
        self.last = time.monotonic()

    def stop(self):
        self.pub.publish(Twist())
        if self.walker:
            self.walker.publish(Twist())


if __name__ == '__main__':
    if os.getenv('XPLORER_WORLD') != 'Erdgeschoss_v1':
        raise SystemExit('Set XPLORER_WORLD=Erdgeschoss_v1 in both terminals')
    rclpy.init()
    node = rclpy.create_node('xplorer_gazebo_navigation')
    with subprocess.Popen(['node', str(ROOT/'navigation.mjs'), *sys.argv[1:]],
                          stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as proc:
        bridge = Bridge(node, proc)
        try:
            while rclpy.ok():
                rclpy.spin_once(node, timeout_sec=.25)
                if time.monotonic()-bridge.last > (5 if bridge.start is not None else 45):
                    raise TimeoutError('Waiting for simulation sensors')
        finally:
            if rclpy.ok():
                bridge.stop()
                time.sleep(.15)
            if proc.poll() is None:
                proc.terminate()
