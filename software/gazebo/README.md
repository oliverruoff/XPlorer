# XPlorer – Gazebo Harmonic prototype

Ubuntu 24.04 desktop with ROS 2 Jazzy and working OpenGL. From the repository root:

```bash
sudo apt install ros-jazzy-ros-gz ros-jazzy-slam-toolbox ros-jazzy-teleop-twist-keyboard ros-jazzy-rviz2
source /opt/ros/jazzy/setup.bash
export ROS_DOMAIN_ID=73 GZ_PARTITION=xplorer_sim ROS_AUTOMATIC_DISCOVERY_RANGE=LOCALHOST
python3 software/gazebo/world.py > /tmp/xplorer.sdf && gz sdf -k /tmp/xplorer.sdf
ros2 launch ./software/gazebo/flat.launch.py
```

For a server without a display, prefix the launch command with `XPLORER_HEADLESS=1`. For software rendering on Mesa, also set `LIBGL_ALWAYS_SOFTWARE=1`. GPU LiDAR still needs a working EGL implementation. Stop headless sessions with Ctrl+C.

Use a dedicated simulation domain, never the hardware domain. Repeat `source` and `export` in each terminal. In a second terminal:

```bash
ros2 topic hz /mapping_scan  # expect ~10 Hz at real time; Ctrl+C
ros2 run teleop_twist_keyboard teleop_twist_keyboard --ros-args -p repeat_rate:=10.0 -p key_timeout:=0.5 -p speed:=0.2
```

Drive straight with `i` through the 80 cm doorway; `k` stops. Stop before closing teleop: the simulated drive retains its last command. Run `rviz2` in another terminal, fixed frame `map`, add Map `/map` and LaserScan `/mapping_scan` (Best Effort). Verify the partition stays fixed while driving and `/odom` changes. Close Gazebo to end the session.

Uses the [provisional track and laser transform](../../docs/setup/software.md), nominal STEP wheel diameter and repository SLAM config. Generic two-room layout; chassis, mass, inertia, friction, skid and scan noise are estimates. Idealized wheel odometry, no LD19 support shadows, hardware EKF, dashboard connection, Nav2 or docking. Do not infer real clearance or positioning accuracy from this model.
