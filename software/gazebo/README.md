# XPlorer – Gazebo Harmonic prototype

Ubuntu 24.04 desktop with ROS 2 Jazzy and working OpenGL. From the repository root:

```bash
sudo apt install ros-jazzy-ros-gz ros-jazzy-slam-toolbox ros-jazzy-teleop-twist-keyboard ros-jazzy-rviz2
source /opt/ros/jazzy/setup.bash
export ROS_DOMAIN_ID=73 GZ_PARTITION=xplorer_sim ROS_AUTOMATIC_DISCOVERY_RANGE=LOCALHOST
python3 software/gazebo/world.py > /tmp/xplorer.sdf && gz sdf -k /tmp/xplorer.sdf
ros2 launch ./software/gazebo/flat.launch.py
```

For a server without a display, prefix the launch command with `XPLORER_HEADLESS=1`. On slower CPUs, `XPLORER_SIM_RATE=0.35` targets 35% of real time without changing the physics step or simulated sensor rates. The default is `1`. For software rendering on Mesa, also set `LIBGL_ALWAYS_SOFTWARE=1`. GPU LiDAR still needs a working EGL implementation. Stop headless sessions with Ctrl+C.

Use a dedicated simulation domain, never the hardware domain. Repeat `source` and `export` in each terminal. In a second terminal:

```bash
ros2 topic hz /mapping_scan  # expect ~10 Hz at real time; Ctrl+C
ros2 run teleop_twist_keyboard teleop_twist_keyboard --ros-args -r cmd_vel:=/xplorer_sim/cmd_vel -p repeat_rate:=10.0 -p key_timeout:=0.5 -p speed:=0.2
```

Drive straight with `i` through the 80 cm doorway; `k` stops. Stop before closing teleop: the simulated drive retains its last command. Run `rviz2` in another terminal, fixed frame `map`, add Map `/map` and LaserScan `/mapping_scan` (Best Effort). Verify the partition stays fixed while driving and `/odom` changes. Close Gazebo to end the session.

On the isolated CPU-only test host, running Gazebo, TF, the bridge and SLAM in separate processes with SLAM pinned to one CPU gave two consecutive passes. To request equivalent affinity on a native Linux ROS installation (replace `2` with an allowed CPU from `taskset -pc $$`):

```bash
XPLORER_HEADLESS=1 XPLORER_SIM_RATE=.35 LIBGL_ALWAYS_SOFTWARE=1 \
  ros2 launch --launch-prefix 'taskset -c 2' --launch-prefix-filter '^async_slam_toolbox_node$' ./software/gazebo/flat.launch.py
```

## Erdgeschoss_v1: Büro → Wohnzimmer → Küche

From the repository root, with the isolated simulation environment above:

```bash
# Terminal 1: the generator itself needs only Python's standard library
export XPLORER_WORLD=Erdgeschoss_v1
python3 software/gazebo/world.py > /tmp/eg.sdf && gz sdf -k /tmp/eg.sdf
ros2 launch ./software/gazebo/flat.launch.py

# Terminal 2: same ROS domain/partition; no teleop, fresh world only
# Planner dependencies: python3-numpy python3-scipy python3-pil
python3 software/gazebo/ground_route.py > /tmp/route.json
python3 software/gazebo/ground_drive.py /tmp/route.json > /tmp/drive.txt
```

Unset `XPLORER_WORLD` for the original two-room test. The internal world name remains `flat`. The backup is read only. Occupied cells (≥50) become merged 65 cm-high collision and visual boxes in map coordinates. Unknown space is not a wall. Heights, stairs, materials and carpets cannot be recovered from this 2-D scan. Dense geometry can run well below real time on CPU.

The offline route excludes unknown and keep-out cells (Treppe); these are **not physical barriers** for teleop. The demo uses the world pose of the only dynamic model, odometry timestamps and a temporary speed ramp, not Nav2, a SLAM-estimated pose or the hardware motor controller. It checks arrival position, not final heading. Forward LiDAR is logged, not used to steer. Columns: simulation seconds, world x/y/yaw, requested m/s and rad/s, goals reached, front scan metres, waypoint index. Stop Gazebo if interrupted. Run tests with `python3 -m unittest discover -s software/gazebo`.

## Automated drive (default layout only)

Start a fresh simulation as above, without teleop. In a second terminal with the same ROS environment, run `python3 -u software/gazebo/drive_test.py`. Only use this with the simulated robot. The script waits for sensors, a map and the simulation velocity subscriber, drives 3 m through the doorway, then turns left 90° to face the sofa. It checks odometry against front lidar distances, sensor freshness and a changed occupancy grid. A failure exits nonzero. Restart Gazebo before each run. Stop the simulator if the test process is forcibly interrupted.

Uses the [provisional track and laser transform](../../docs/setup/software.md), nominal STEP wheel diameter and repository SLAM config. Generic two-room layout; chassis, mass, inertia, friction, skid and scan noise are estimates. Idealized wheel odometry, no LD19 support shadows, hardware EKF, dashboard connection, Nav2 or docking. Do not infer real clearance or positioning accuracy from this model.
