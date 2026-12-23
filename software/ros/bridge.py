"""ROS 2 read-only bring-up bridge for LD19, encoder, IMU and power telemetry."""
import math
import os
import time
from uuid import uuid4

import rclpy
import serial
from rclpy.node import Node
from nav_msgs.msg import Odometry
from rclpy.qos import qos_profile_sensor_data
from sensor_msgs.msg import Imu, LaserScan, JointState
from std_msgs.msg import Float32MultiArray

from ld19 import Decoder
from lidar_mask import IGNORE_THROUGH, PoleMask, SCAN_BINS, ScanBins
from local_api import serve
from odometry import WheelOdometry
from drive_balance import DriveBalance, MAX_DUTY, controller_duties
from curve_lab import CurveDrive


class Bridge(Node):
    def __init__(self):
        super().__init__('xplorer_bridge')
        self.raw_scan = self.create_publisher(LaserScan, 'scan_raw', qos_profile_sensor_data)
        transform = os.getenv('XPLORER_LASER_TF')
        raw_only = os.getenv('XPLORER_LIDAR_RAW_ONLY') == '1'
        if os.getenv('XPLORER_LIDAR') and not transform and not raw_only:
            raise ValueError('Set XPLORER_LASER_TF before connecting the LD19')
        self.scan = None if raw_only else self.create_publisher(LaserScan, 'scan', qos_profile_sensor_data)
        self.mapping = None
        cad_offset = os.getenv('XPLORER_LASER_CAD_OFFSET', '0,0')
        mask = PoleMask.from_transform(transform, cad_offset) if transform else PoleMask()
        self.samples = ScanBins(mask)
        self.imu = self.create_publisher(Imu, 'imu/data_raw', 10)
        self.encoders = self.create_publisher(JointState, 'encoder_counts', qos_profile_sensor_data)
        calibration = os.getenv('XPLORER_WHEEL_CALIBRATION')
        self.wheels = WheelOdometry(*map(float, calibration.split(','))) if calibration else None
        if os.getenv('XPLORER_SLAM') == '1' and transform and self.wheels and self.scan is not None:
            from mapping import Mapping
            self.mapping = Mapping(self)
        # Encoder counts per turn were measured with the wheels unloaded.
        # CAD tire diameter and track are still nominal until the floor trial.
        circumference = math.pi * .0685
        self.preview = self.wheels or WheelOdometry(circumference / 2497, -circumference / 2494, .173, max_speed=2.)
        self.wheel_segment = uuid4().hex
        self.controller_clock = None
        self.drive_command = (0, 0, 0.)
        self.curve = CurveDrive()
        self.velocity_mode = False
        self.drive_balance = DriveBalance()
        self.drive_telemetry_at = -math.inf
        self.odom = self.create_publisher(Odometry, 'wheel/odometry', 10)
        self.power = self.create_publisher(Float32MultiArray, 'power', qos_profile_sensor_data)
        self.lidar = self.open_serial('XPLORER_LIDAR', 230400)
        self.esp = None
        self.esp_retry_at = 0.
        self.esp_received_at = -math.inf
        self.decoder = Decoder()
        self.scan_started = None
        self.last_angle = None
        self.serial_line = bytearray()
        self.discard_line = False
        self.latest_power = {}
        self.latest_imu = None
        self.latest_scan = None
        self.last_range_scan_at = None
        self.energy_request = ('active', 0.)
        self.sleeping = False
        self.last_scan_publish = 0.
        self.latest_wheels = None
        self.laser_yaw = float(transform.split(",")[3]) if transform else None
        self.create_timer(.02, self.poll)

    def open_serial(self, variable, baud):
        device = os.getenv(variable)
        if not device:
            return None
        try:
            return serial.Serial(device, baud, timeout=0, write_timeout=.01)
        except serial.SerialException as error:
            self.get_logger().error(str(error))
            return None

    def energy(self, mode):
        self.energy_request = (mode, time.monotonic() + 3.)

    def poll(self):
        now = time.monotonic()
        mode, expires_at = self.energy_request
        if now >= expires_at or self.drive_command[2] > now:
            mode = 'active'
        sleeping = mode == 'deep'
        if sleeping != self.sleeping:
            self.sleeping = sleeping
            self.latest_scan = self.last_angle = self.scan_started = None
            self.last_range_scan_at = None
            self.samples.clear()
            self.decoder = Decoder()
        self.reduced = mode == 'standby'
        if self.lidar:
            try:
                data = self.lidar.read(4096)
                if not sleeping:
                    for angle, distance, intensity in self.decoder.feed(data):
                        self.lidar_sample(angle, distance, intensity, now)
            except serial.SerialException:
                self.lidar.close()
                self.lidar = None
        if self.esp is None and os.getenv('XPLORER_ESP') and now >= self.esp_retry_at:
            self.esp_retry_at = now + 1.
            self.esp = self.open_serial('XPLORER_ESP', 115200)
            self.esp_received_at = now
            if self.esp is not None:
                self.get_logger().info('ESP32 serial port opened; waiting for telemetry')
        if self.esp:
            try:
                if now - self.esp_received_at > 1.5:
                    raise serial.SerialException('no valid ESP32 telemetry for 1.5 seconds')
                if not self.drive_ready():
                    self.drive_command = (0, 0, 0.)
                command = self.drive_command
                left, right, expires = command[:3]
                active = (left or right) and now < expires
                # Never reinterpret a slow wheel velocity as open-loop PWM on
                # a controller restart or a change of drive protocol.
                if len(command) == 4 and command[3] == 'dock':
                    active = active and self.dock_ready()
                    self.curve.reset()
                elif self.velocity_mode:
                    # No host PWM correction on top of the ESP32 speed loop.
                    if active and len(command) == 4:
                        wheels = self.latest_wheels
                        if not wheels or not wheels.get('curveReady') or not 0 <= int(time.time()*1000) - wheels['observedAt'] <= 150:
                            self.curve.failed = True
                        active = not self.curve.failed
                    else:
                        self.curve.reset()
                elif active and len(command) == 4:
                    self.drive_balance.output(0, 0, now)
                    left, right = self.curve.step((left, right), self.latest_wheels, self.preview.scale, int(time.time()*1000))
                    active = left and right
                else:
                    self.curve.reset()
                    left, right = self.drive_balance.output(left if active else 0, right if active else 0, now)
                if not self.velocity_mode:
                    left, right = controller_duties(left, right)
                opcode = 'V' if self.velocity_mode else 'D'
                self.esp.write(f'{opcode} {left} {right}\n'.encode('ascii') if active else b'S\n')
                for byte in self.esp.read(4096):
                    if byte == 10:
                        if not self.discard_line:
                            self.controller_sample(self.serial_line)
                        self.serial_line.clear()
                        self.discard_line = False
                    elif len(self.serial_line) < 224 and not self.discard_line:
                        self.serial_line.append(byte)
                    else:
                        self.discard_line = True
            except OSError as error:
                self.get_logger().warning(f'ESP32 serial connection lost: {error}; retrying')
                self.drive_command = (0, 0, 0.)
                self.drive_telemetry_at = -math.inf
                self.drive_balance = DriveBalance()
                self.curve.reset()
                self.latest_wheels = None
                self.serial_line.clear()
                self.discard_line = False
                # Keep the odometry pose for SLAM, but do not integrate ticks across the gap.
                self.preview.last = self.controller_clock = None
                self.wheel_segment = uuid4().hex
                try:
                    self.esp.close()
                except OSError as close_error:
                    self.get_logger().warning(f'Could not close ESP32 serial port cleanly: {close_error}')
                self.esp = None
                self.esp_retry_at = now + 1.

    def lidar_sample(self, angle, distance, intensity, now):
        if self.last_angle is not None and self.last_angle > 300 and angle < 60:
            if (self.scan_started is not None and len(self.samples.raw) >= 180 and
                    (not self.reduced or now - self.last_scan_publish >= .4)):
                self.last_scan_publish = now
                scan = LaserScan()
                scan.header.stamp = self.get_clock().now().to_msg()
                scan.header.frame_id = 'laser'
                scan.angle_min = -math.pi
                scan.angle_increment = math.tau / SCAN_BINS
                scan.angle_max = scan.angle_min + (SCAN_BINS - 1) * scan.angle_increment
                scan.scan_time = now - self.scan_started
                scan.range_min, scan.range_max = IGNORE_THROUGH + .001, 12.
                scan.ranges, scan.intensities = map(list, zip(*self.samples.raw_scan()))
                self.raw_scan.publish(scan)
                filtered_ranges, filtered_intensities = map(list, zip(*self.samples.filtered_scan()))
                if self.scan is not None:
                    scan.ranges, scan.intensities = filtered_ranges, filtered_intensities
                    self.scan.publish(scan)
                    if self.mapping:
                        self.mapping.scan(scan)
                # The read-only dashboard can use a laser-relative frame even in ROS raw-only mode.
                self.latest_scan = dict(
                    ranges=[round(value, 3) if math.isfinite(value) else None for value in filtered_ranges],
                    yaw=self.laser_yaw if self.scan is not None else None,
                    observedAt=int(time.time()*1000),
                )
                if any(value is not None and .03 <= value <= 12 for value in self.latest_scan['ranges']):
                    self.last_range_scan_at = self.latest_scan['observedAt']
            self.scan_started = now
            self.samples.clear()
        self.last_angle = angle
        self.samples.add(angle, distance, intensity)

    def controller_sample(self, line):
        try:
            tag, left, right, imu, power, ax, ay, az, gz, volts, amps, protocol, *extra = line.decode('ascii').split()
            if tag != 'T' or len(extra) not in (0, 7, 8, 9, 11):
                return
            diagnostics = list(map(int, extra[:7]))
            motor_duty = list(map(int, extra[7:9]))
            temperature = int(extra[9]) / 340 + 36.53 if len(extra) == 11 else None
            esp_temperature = float(extra[10]) if len(extra) == 11 else None
            # Controller labels are reversed on the installed robot. Map first,
            # then apply the forward polarity of each physical wheel in odometry.
            counts = [int(right), int(left)]
            a = [int(value) * 9.80665 / 16384 for value in (ax, ay, az)]
            yaw = math.radians(int(gz) / 131)
            values = [float(volts), float(amps)]
            if not all(map(math.isfinite, values)) or not all(0 <= count < 2**32 for count in counts+diagnostics):
                return
        except (ValueError, UnicodeError):
            return
        stamp = self.get_clock().now().to_msg()
        self.esp_received_at = time.monotonic()
        self.velocity_mode = protocol == '3'
        self.drive_telemetry_at = self.esp_received_at if protocol in ('2', '3') and len(motor_duty) == 2 else -math.inf
        msg = JointState()
        msg.header.stamp = stamp
        msg.name = ['left_encoder_ticks', 'right_encoder_ticks']
        msg.position = list(map(float, counts))
        self.encoders.publish(msg)
        # The controller transmits wrapping unsigned 32-bit counters.
        left_ticks, right_ticks = ((count + 2**31) % 2**32 - 2**31 for count in counts)
        now = time.monotonic()
        if diagnostics:
            uptime = diagnostics[0]
            if self.controller_clock is not None:
                previous_uptime, previous_time = self.controller_clock
                elapsed = (uptime - previous_uptime) % 2**32
                if elapsed <= 500:
                    now = previous_time + elapsed / 1000
                else:
                    self.preview.last = None
                    self.wheel_segment = uuid4().hex
            self.controller_clock = uptime, now
        previous = self.preview.last
        reading = self.preview.update(counts, now)
        if previous is not None and reading is None:
            self.wheel_segment = uuid4().hex
        pose = dict(
            x=self.preview.x, y=self.preview.y, yaw=self.preview.yaw,
            track=self.preview.track, calibrated=self.wheels is not None, segment=self.wheel_segment,
            net=self.preview.net_ticks[:], travel=diagnostics[5:][::-1] or self.preview.travel_ticks[:],
            distance=self.preview.travel,
        )
        wheels = dict(left=left_ticks, right=right_ticks, observedAt=int(time.time()*1000), pose=pose,
                      velocityMode=self.velocity_mode)
        if esp_temperature is not None and math.isfinite(esp_temperature):
            wheels['espTemperatureC'] = esp_temperature
        if diagnostics:
            wheels['channels'] = diagnostics[3:5] + diagnostics[1:3]
        if len(motor_duty) == 2 and max(map(abs, motor_duty)) <= MAX_DUTY:
            wheels['motorDuty'] = motor_duty
        wheels['curveReady'] = bool(self.wheels and reading and 'motorDuty' in wheels and not self.curve.failed)
        self.latest_wheels = wheels
        if not self.velocity_mode:
            self.drive_balance.observe(counts, now, motor_duty, self.preview.scale, self.esp_received_at)
        if self.wheels and reading:
            x, y, yaw_angle, linear, angular = reading
            odom = Odometry()
            odom.header.stamp = stamp
            odom.header.frame_id = 'odom'
            odom.child_frame_id = 'base_link'
            odom.pose.pose.position.x = x
            odom.pose.pose.position.y = y
            odom.pose.pose.orientation.z = math.sin(yaw_angle/2)
            odom.pose.pose.orientation.w = math.cos(yaw_angle/2)
            odom.twist.twist.linear.x = linear
            odom.twist.twist.angular.z = angular
            odom.twist.covariance[0] = .005
            odom.twist.covariance[7] = .005
            odom.twist.covariance[35] = .03
            self.odom.publish(odom)
        if imu == '1':
            reading = Imu()
            reading.header.stamp = stamp
            reading.header.frame_id = 'imu_link'
            reading.orientation_covariance[0] = -1.
            reading.angular_velocity.z = yaw
            reading.angular_velocity_covariance[8] = .02
            reading.linear_acceleration.x, reading.linear_acceleration.y, reading.linear_acceleration.z = a
            self.imu.publish(reading)
            self.latest_imu = dict(ax=a[0], ay=a[1], az=a[2], yawRate=yaw, observedAt=int(time.time()*1000))
            if temperature is not None:
                self.latest_imu['temperatureC'] = temperature
        if power == '1':
            reading = Float32MultiArray()
            reading.data = values
            self.power.publish(reading)
            self.latest_power = dict(voltage=values[0], current=values[1], observedAt=int(time.time()*1000))

    def drive_ready(self):
        return not self.sleeping and self.esp is not None and time.monotonic() - self.drive_telemetry_at <= .35

    def dock_ready(self):
        scan = self.latest_scan
        return bool(self.velocity_mode and self.drive_ready() and self.latest_wheels and
                    self.latest_wheels.get('curveReady') and time.monotonic() - self.drive_telemetry_at <= .18 and
                    scan and scan.get('yaw') is not None and self.last_range_scan_at is not None and
                    0 <= int(time.time()*1000) - self.last_range_scan_at < 300)

    def dock_drive(self, left, right):
        self.drive_command = (0, 0, 0.)
        if not left and not right:
            return True
        straight = left * right > 0 and max(abs(left), abs(right)) <= 90 and abs(left-right) <= 40
        pivot = left == -right and 0 < abs(left) <= 70
        if not self.dock_ready() or not (straight or pivot):
            return False
        self.drive_command = (left, right, time.monotonic() + .12, 'dock')
        return True

    def curve_drive(self, left, right):
        if (not self.drive_ready() or not self.latest_wheels or not self.latest_wheels.get('curveReady') or
                self.curve.failed or max(left, right) != MAX_DUTY or min(left, right) not in (108, 126, 144, 162)):
            self.drive_command = (0, 0, 0.)
            return False
        self.drive_command = (left, right, time.monotonic() + .18, 'curve')
        return True

    def manual_drive(self, left, right):
        if not self.drive_ready():
            self.drive_command = (0, 0, 0.)
            return False
        self.drive_command = (left, right, time.monotonic() + .18)
        return True


def main():
    rclpy.init()
    node = Bridge()
    path = os.getenv("XPLORER_ROS_SOCKET")
    server = serve(path, lambda: {**node.latest_power, 'imu': node.latest_imu, 'scan': node.latest_scan,
                                    'wheels': node.latest_wheels, 'driveReady': node.drive_ready(),
                                    'mappingReady': bool(node.mapping and node.mapping.ready())},
                    node.manual_drive, node.mapping, node.curve_drive, node.energy, node.dock_drive) if path else None
    try:
        rclpy.spin(node)
    except KeyboardInterrupt:
        pass
    finally:
        if server:
            server.shutdown()
            os.unlink(path)
            server.server_close()
        for port in (node.esp, node.lidar):
            if port and port.is_open:
                port.close()
        node.destroy_node()
        rclpy.try_shutdown()


if __name__ == '__main__':
    main()
