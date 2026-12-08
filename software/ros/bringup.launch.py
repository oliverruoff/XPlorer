"""Optional calibrated odometry and SLAM bring-up inside the ROS container."""
from pathlib import Path
import math
import os

from launch import LaunchDescription
from launch.actions import ExecuteProcess, IncludeLaunchDescription
from launch.launch_description_sources import PythonLaunchDescriptionSource
from launch_ros.actions import Node
from ament_index_python.packages import get_package_share_directory


ROOT = Path(__file__).parent


def required_numbers(name, count):
    fields = [float(value) for value in os.environ[name].split(',')]
    if len(fields) != count or not all(map(math.isfinite, fields)):
        raise ValueError(f'{name} requires {count} finite values')
    return fields


def static_transform(child, values):
    x, y, z, yaw, pitch, roll = map(str, values)
    return Node(package='tf2_ros', executable='static_transform_publisher', arguments=[
        '--x', x, '--y', y, '--z', z, '--yaw', yaw, '--pitch', pitch, '--roll', roll,
        '--frame-id', 'base_link', '--child-frame-id', child,
    ])


def generate_launch_description():
    required_numbers('XPLORER_WHEEL_CALIBRATION', 3)
    slam_launch = Path(get_package_share_directory('slam_toolbox'))/'launch'/'online_async_launch.py'
    return LaunchDescription([
        ExecuteProcess(cmd=['python3', str(ROOT/'bridge.py')], output='screen',
                       additional_env={'XPLORER_SLAM': '1'}),
        static_transform('laser', required_numbers('XPLORER_LASER_TF', 6)),
        static_transform('imu_link', required_numbers('XPLORER_IMU_TF', 6)),
        Node(package='robot_localization', executable='ekf_node', name='ekf_filter_node',
             parameters=[str(ROOT/'config'/'ekf.yaml')]),
        IncludeLaunchDescription(PythonLaunchDescriptionSource(str(slam_launch)), launch_arguments={
            'slam_params_file': str(ROOT/'config'/'slam.yaml'),
            'use_sim_time': 'false',
        }.items()),
    ])
