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

## Production navigation in Gazebo (recommended)

Use Node.js 24 and ROS 2 Jazzy. From the repository root in **both** terminals, first source ROS, then use an isolated simulation domain/partition and select the identical world:

```bash
source /opt/ros/jazzy/setup.bash
export ROS_DOMAIN_ID=90 GZ_PARTITION=xplorer_nav ROS_AUTOMATIC_DISCOVERY_RANGE=LOCALHOST
export XPLORER_WORLD=Erdgeschoss_v1 XPLORER_CROSSING=1
# Optional for both: export XPLORER_HEADLESS=1 LIBGL_ALWAYS_SOFTWARE=1
```

```bash
# Terminal 1: fresh simulator, no teleop or other drive script
ros2 launch ./software/gazebo/flat.launch.py
# Terminal 2: wait for startup, then run once and evaluate the JSONL log
python3 software/gazebo/navigation_bridge.py > /tmp/crossing.jsonl
python3 software/gazebo/crossing_report.py /tmp/crossing.jsonl
```

Stop the simulator after each run, especially if interrupted: Gazebo retains velocity commands. For a regular run unset `XPLORER_CROSSING` in both terminals before launch; the robot starts in Büro, with a named destination passed to `navigation_bridge.py`, e.g. `Küche` (default: Wohnzimmer). The crossing report applies only to the default crossing scenario.

The crossing starts on the last approach to Wohnzimmer. After 1.6 simulated seconds a 38 cm diameter cylinder moves sideways at 0.8 m/s for one second, then stays in the path. This tests moving geometry, not person recognition. `crossing.json` specifies both spawn poses and the walk. The navigation process receives **only** the configured start, saved map, 360 binned LiDAR ranges and wheel odometry. Ground truth goes into the evaluation log only. A passing report requires the walker at the crossing, a route update after movement begins, no sampled footprint overlap, controller completion and a final LiDAR position within 10 cm of the goal. The sampled gap is not a continuous collision or safety guarantee.

The Node adapter runs `corridor`, `driveRoute` with all hardware control branches, live mapping, `changes` and the default 40 cm movement buffer. Simulated time drives the controller. It uses `straightSpeed` and `motorStep` from the existing motor model, with the simulator's provisional gain for unequal duties. Gazebo limits the resulting Twist. This is not a firmware emulator: tire slip, pivot gain, motor lag, hardware latency, LiDAR blind spots and chassis dimensions need calibration. No camera, learned floor patches, external recovery agent or hardware driver is connected. No hardware settings are changed.

## Ground-truth demo only: Büro → Wohnzimmer → Küche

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
