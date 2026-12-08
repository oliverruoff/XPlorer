"""Export an isolated SLAM Toolbox capture through the private bridge socket."""
import math
from threading import Event, Lock

from nav_msgs.msg import OccupancyGrid
from rclpy.qos import DurabilityPolicy, QoSProfile, qos_profile_sensor_data
from rclpy.time import Time
from sensor_msgs.msg import LaserScan
from slam_toolbox.srv import Reset
from tf2_ros import Buffer, TransformException, TransformListener


class Mapping:
    def __init__(self, node):
        self.node = node
        self.lock = Lock()
        self.session = None
        self.started = None
        self.grid = None
        self.scans = node.create_publisher(LaserScan, 'mapping_scan', qos_profile_sensor_data)
        self.client = node.create_client(Reset, '/slam_toolbox/reset')
        self.tf = Buffer()
        self.listener = TransformListener(self.tf, node)
        node.create_subscription(OccupancyGrid, 'map', self.update_map,
                                 QoSProfile(depth=1, durability=DurabilityPolicy.TRANSIENT_LOCAL))

    def ready(self):
        return self.client.service_is_ready()

    def start(self, session):
        with self.lock:
            if not self.ready():
                return False
            self.session = session
            self.started = self.grid = None
            future = self.client.call_async(Reset.Request())
        complete = Event()
        future.add_done_callback(lambda _: complete.set())
        success = complete.wait(1) and future.exception() is None and future.result().result == Reset.Response.RESULT_SUCCESS
        if not success:
            self.client.remove_pending_request(future)
            self.stop(session)
            return False
        with self.lock:
            if self.session == session:
                self.started = self.node.get_clock().now()
                return True
        return False

    def stop(self, session):
        with self.lock:
            if self.session == session:
                self.session = self.started = self.grid = None
        return True

    def scan(self, scan):
        with self.lock:
            if self.started is not None:
                self.scans.publish(scan)

    def update_map(self, msg):
        info = msg.info
        with self.lock:
            if self.started is None or Time.from_msg(msg.header.stamp) < self.started:
                return
            if not 0 < info.width * info.height <= 1_000_000:
                return
            self.grid = dict(width=info.width, height=info.height, resolution=info.resolution,
                             origin=dict(x=info.origin.position.x, y=info.origin.position.y),
                             cells=list(msg.data))

    def snapshot(self):
        with self.lock:
            if self.grid is None:
                return None
            pose = None
            try:
                tf = self.tf.lookup_transform('map', 'base_link', Time()).transform
                q = tf.rotation
                pose = dict(x=tf.translation.x, y=tf.translation.y,
                            heading=math.atan2(2*(q.w*q.z + q.x*q.y), 1-2*(q.y*q.y + q.z*q.z)))
            except TransformException:
                pass
            return dict(session=self.session, grid=self.grid, pose=pose)
