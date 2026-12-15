FROM ros:jazzy-ros-base
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3-serial ros-jazzy-nav2-bringup ros-jazzy-slam-toolbox ros-jazzy-robot-localization \
    && rm -rf /var/lib/apt/lists/*
ENV ROS_AUTOMATIC_DISCOVERY_RANGE=LOCALHOST
WORKDIR /opt/xplorer
COPY bridge.py ld19.py lidar_mask.py supervisor.py local_api.py relocalization.py odometry.py drive_balance.py curve_lab.py docking.py mapping.py bringup.launch.py ./
COPY config ./config
CMD ["python3", "bridge.py"]
