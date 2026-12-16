"""Simulation-only ground-truth waypoint follower. Run on a fresh ground floor."""
import json
from math import atan2, hypot, pi, remainder
import sys
import time

import rclpy
from geometry_msgs.msg import Twist
from nav_msgs.msg import Odometry
from sensor_msgs.msg import LaserScan
from tf2_msgs.msg import TFMessage


class Drive:
    def __init__(self, node, paths):
        self.paths = paths
        self.stage = self.index = 0
        self.speed = self.wait = 0.
        self.last = -1.
        self.start = self.pose = self.scan = None
        self.updated = time.monotonic()
        self.pub = node.create_publisher(Twist, '/xplorer_sim/cmd_vel', 5)
        node.create_subscription(TFMessage, '/world/flat/dynamic_pose/info', self.location, 1)
        node.create_subscription(LaserScan, '/mapping_scan', self.laser, 1)
        node.create_subscription(Odometry, '/odom', self.tick, 1)

    def location(self, message):
        # The single dynamic model comes first; following transforms are links.
        transform = message.transforms[0].transform
        p, q = transform.translation, transform.rotation
        if self.pose is None and hypot(p.x-self.paths[0][0][0], p.y-self.paths[0][0][1]) > .05:
            raise RuntimeError('Expected a fresh Erdgeschoss_v1 world at Büro')
        self.pose = p.x, p.y, atan2(2*(q.w*q.z+q.x*q.y), 1-2*(q.y*q.y+q.z*q.z))
        self.updated = time.monotonic()

    def laser(self, message):
        i = round((1.53589-message.angle_min)/message.angle_increment)
        self.scan = sorted(message.ranges[i-3:i+4])[3]

    def follow(self, t, x, y, yaw):
        path = self.paths[self.stage]

        def distance(i):
            return hypot(path[i][0]-x, path[i][1]-y)

        self.index = min(range(self.index, min(self.index+10, len(path))), key=distance)
        k = self.index
        while k < len(path)-1 and distance(k) < .18:
            k += 1
        if distance(-1) < .035:
            self.stage += 1
            self.index = 0
            self.wait = t+1.5
            return 0., 0.
        error = remainder(atan2(path[k][1]-y, path[k][0]-x)-yaw, 2*pi)
        speed = min(.31, 1.4*distance(-1))*max(0., 1-abs(error)*1.35)
        return speed, max(-1.45, min(1.45, 4*error))

    def tick(self, message):
        if self.pose is None or self.scan is None or not self.pub.get_subscription_count():
            return
        stamp = message.header.stamp
        now = stamp.sec + stamp.nanosec*1e-9
        if self.start is None:
            self.start = now
        t = now-self.start
        if t-self.last < .035:
            return
        if t > 150 or time.monotonic()-self.updated > 3:
            raise RuntimeError('Route timeout or stale Gazebo pose')
        dt = min(.04, t-self.last)
        self.last = t
        x, y, yaw = self.pose
        target, turn = 0., 0.
        if t > self.wait:
            if self.stage == len(self.paths):
                raise SystemExit(0)
            target, turn = self.follow(t, x, y, yaw)
        self.speed = max(self.speed-.6*dt, min(self.speed+.26*dt, target))
        cmd = Twist()
        cmd.linear.x, cmd.angular.z = self.speed, turn
        self.pub.publish(cmd)
        print(t, x, y, yaw, self.speed, turn, self.stage, self.scan, self.index, flush=True)


if __name__ == '__main__':
    with open(sys.argv[1]) as file:
        paths = json.load(file)
    rclpy.init()
    node = rclpy.create_node('ground_drive')
    drive = Drive(node, paths)
    try:
        rclpy.spin(node)
    finally:
        if rclpy.ok():
            drive.pub.publish(Twist())
            node.destroy_node()
            rclpy.shutdown()
