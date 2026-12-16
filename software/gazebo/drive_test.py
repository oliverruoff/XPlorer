"""Closed-loop acceptance drive in a freshly started flat simulation only."""
import math
import time

import rclpy
from geometry_msgs.msg import Twist
from nav_msgs.msg import Odometry, OccupancyGrid
from rclpy.qos import QoSProfile, ReliabilityPolicy
from sensor_msgs.msg import Imu, LaserScan


def require(ok, message):
    if not ok:
        raise RuntimeError(message)


def stamp(msg):
    t = msg.header.stamp
    return t.sec + t.nanosec * 1e-9


def main():
    rclpy.init()
    node = rclpy.create_node('xplorer_flat_test')
    data = {}
    latest = QoSProfile(depth=1, reliability=ReliabilityPolicy.BEST_EFFORT)
    for key, cls in [('odom', Odometry), ('mapping_scan', LaserScan), ('imu', Imu), ('map', OccupancyGrid)]:
        node.create_subscription(cls, '/' + key, lambda msg, k=key: data.update({k: msg}),
                                 latest)
    pub = node.create_publisher(Twist, '/xplorer_sim/cmd_vel', 1)

    def until(done, seconds, label):
        deadline = time.monotonic() + seconds
        while not done():
            require(time.monotonic() < deadline, 'Timeout: ' + label + ' received ' + str(list(data)))
            rclpy.spin_once(node, timeout_sec=.1)

    def x():
        return data['odom'].pose.pose.position.x

    def yaw():
        q = data['odom'].pose.pose.orientation
        return 2 * math.atan2(q.z, q.w)

    def front():
        scan = data['mapping_scan']
        require(scan.header.frame_id == 'laser' and len(scan.ranges) == 450, 'Unexpected lidar')
        i = round((1.53589 - scan.angle_min) / scan.angle_increment)
        return scan.ranges[i]

    def drive(remaining, turning=False):
        cmd = Twist()
        last = 0

        def tick():
            nonlocal last
            if remaining() <= .005:
                return True
            if time.monotonic() - last > .08:
                now = stamp(data['odom'])
                require(all(abs(now - stamp(data[k])) < .6 for k in ('mapping_scan', 'imu')), 'Stale sensor')
                speed = max(.035, min(.45 if turning else .25, remaining() * .8))
                if turning:
                    cmd.angular.z = speed
                else:
                    cmd.linear.x = speed
                pub.publish(cmd)
                last = time.monotonic()
            return False

        try:
            until(tick, 100, 'motion')
        finally:
            pub.publish(Twist())
        end = stamp(data['odom']) + .6
        until(lambda: stamp(data['mapping_scan']) > end, 10, 'settle')
        print(f'x={x():.3f} m yaw={math.degrees(yaw()):.1f} deg front={front():.3f} m')

    try:
        until(lambda: len(data) == 4 and pub.get_subscription_count() == 1, 35, 'startup')
        require(abs(x()) < .02 and abs(yaw()) < .02 and abs(front() - 5.017) < .1, 'Reset flat first')
        initial = data['map']
        print('Ready: odometry, lidar, IMU, map')
        drive(lambda: 3 - x())
        require(abs(x() - 3) < .08 and abs(front() - 2.017) < .12, 'Door crossing')
        drive(lambda: math.pi / 2 - yaw(), turning=True)
        require(abs(yaw() - math.pi / 2) < .08 and abs(front() - 1.117) < .15, 'Turn towards sofa')
        def updated():
            return stamp(data['map']) > stamp(initial) + 10 and data['map'].data != initial.data

        try:
            until(updated, 20, 'SLAM update after motion')
        finally:
            print(f"Map time advanced {stamp(data['map']) - stamp(initial):.1f} s; "
                  f"grid changed: {data['map'].data != initial.data}")
        print('PASS: doorway, turn and map update')
    finally:
        node.destroy_node()
        rclpy.shutdown()


if __name__ == '__main__':
    main()
