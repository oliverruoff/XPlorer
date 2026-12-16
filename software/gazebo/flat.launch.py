import os
from pathlib import Path
from runpy import run_path
from tempfile import NamedTemporaryFile

from ament_index_python.packages import get_package_share_directory
from launch.actions import IncludeLaunchDescription, SetEnvironmentVariable, TimerAction
from launch.launch_description_sources import PythonLaunchDescriptionSource
from launch import LaunchDescription
from launch.actions import ExecuteProcess, RegisterEventHandler, EmitEvent, OpaqueFunction
from launch.event_handlers import OnProcessExit, OnShutdown
from launch.events import Shutdown
from launch_ros.actions import Node


def generate_launch_description():
    root = Path(__file__).resolve().parent
    model = run_path(str(root / 'world.py'))
    with NamedTemporaryFile(mode='w', suffix='.sdf', delete=False) as sdf:
        sdf.write(model['world']())
    flags = ['-s', '--headless-rendering'] if os.getenv('XPLORER_HEADLESS') == '1' else []
    sim = ExecuteProcess(cmd=['gz', 'sim', '-r', *flags, sdf.name], output='screen')
    poses = []
    if os.getenv('XPLORER_WORLD') == 'Erdgeschoss_v1':
        poses = ['/world/flat/dynamic_pose/info@tf2_msgs/msg/TFMessage[gz.msgs.Pose_V']
    if os.getenv('XPLORER_CROSSING') == '1':
        poses.append('/walker@geometry_msgs/msg/Twist]gz.msgs.Twist')
    bridge = Node(package='ros_gz_bridge', executable='parameter_bridge',
                  remappings=[('/cmd_vel', '/xplorer_sim/cmd_vel')], arguments=[
        '/clock@rosgraph_msgs/msg/Clock[gz.msgs.Clock',
        '/cmd_vel@geometry_msgs/msg/Twist]gz.msgs.Twist',
        '/odom@nav_msgs/msg/Odometry[gz.msgs.Odometry',
        '/tf@tf2_msgs/msg/TFMessage[gz.msgs.Pose_V',
        '/mapping_scan@sensor_msgs/msg/LaserScan[gz.msgs.LaserScan',
        '/imu@sensor_msgs/msg/Imu[gz.msgs.IMU', *poses])
    x, y, z, roll, pitch, yaw = model['LASER'].split()
    laser = Node(package='tf2_ros', executable='static_transform_publisher', arguments=[
        '--x', x, '--y', y, '--z', z, '--yaw', yaw, '--pitch', pitch, '--roll', roll,
        '--frame-id', 'base_link', '--child-frame-id', 'laser'])
    launch = Path(get_package_share_directory('slam_toolbox')) / 'launch/online_async_launch.py'
    slam = IncludeLaunchDescription(PythonLaunchDescriptionSource(str(launch)), launch_arguments={
        'slam_params_file': str(root.parent / 'ros/config/slam.yaml'), 'use_sim_time': 'true',
        'autostart': 'true'}.items())
    return LaunchDescription([
        RegisterEventHandler(OnShutdown(on_shutdown=[OpaqueFunction(
            function=lambda context: Path(sdf.name).unlink(missing_ok=True))])),
        *[RegisterEventHandler(OnProcessExit(target_action=process,
            on_exit=[EmitEvent(event=Shutdown(reason='Simulation component exited'))]))
          for process in (sim, bridge, laser)],
        SetEnvironmentVariable('OMP_NUM_THREADS', '1'),
        SetEnvironmentVariable('OPENBLAS_NUM_THREADS', '1'),
        sim, bridge, laser, TimerAction(period=3.0, actions=[slam])])
