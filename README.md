
# Autonomous Indoor Companion Robot

An open-source DIY robotics project focused on building an autonomous, intelligent and interactive indoor companion robot.

The robot is designed to navigate autonomously through a home, transport small objects, interact with its environment and integrate into an existing smart home ecosystem.

The goal is to create more than just a mobile robotic platform — a useful everyday assistant with a friendly, pet-like personality that feels like a natural part of the household.

## Project Goals

- Build a compact, affordable and modular autonomous robot.
- Automatically create and maintain a map of its environment.
- Navigate precisely between rooms and predefined locations.
- Transport small objects between different locations within the home.
- Automatically return to a charging station when needed.
- Integrate seamlessly into an existing smart home ecosystem.
- Provide real-time video and audio capabilities.
- Enable natural interaction through voice and sound.
- Develop a friendly and recognizable personality.
- Use readily available hardware and 3D-printable mechanical components.
- Maintain an extensible architecture for future hardware and software improvements.

## Planned Features

### Autonomous Navigation

- 360° LiDAR-based environmental scanning
- Simultaneous Localization and Mapping (SLAM)
- Automatic creation of indoor maps
- Precise localization within existing maps
- Sensor fusion using LiDAR, wheel encoders and IMU data
- Autonomous path planning
- Dynamic obstacle detection and avoidance
- Navigation between predefined rooms and locations
- Autonomous exploration of unknown environments

### Object Transportation

- Transportation of small household objects
- Delivery of objects between predefined locations
- Modular cargo platform
- Configurable pickup and delivery destinations
- Smart home-triggered transportation tasks

### Autonomous Charging

- Continuous battery voltage and current monitoring
- Battery state-of-charge estimation
- Automatic return to the charging station when the battery is low
- Autonomous docking
- Contact-based charging
- Automatic charging status detection
- Resume interrupted tasks after charging

### Smart Home Integration

- Home Assistant integration
- Remote robot control
- Real-time robot status monitoring
- Battery level monitoring
- Current location and navigation status
- Room-based navigation commands
- Smart home automation triggers
- Remote execution of transportation tasks
- Camera live stream integration

### Audio & Video

- Real-time camera streaming
- Remote visual monitoring
- USB microphone for audio input
- USB speaker for audio output
- Voice commands
- Text-to-speech capabilities
- Interactive sound effects
- Optional remote audio communication

### Companion Behavior

- Friendly and recognizable personality
- Context-aware interactions
- Audio feedback for actions and events
- Autonomous idle behavior
- Configurable behavior patterns
- Interactive responses to household events
- Optional AI-powered conversations
- Pet-like interaction without compromising practical functionality

## System Architecture

The robot uses a distributed computing architecture consisting of a Raspberry Pi for high-level processing and an ESP32 microcontroller for low-level hardware control.

### Raspberry Pi

Responsible for:

- LiDAR data processing
- SLAM
- Localization
- Path planning
- Navigation
- Camera streaming
- Audio processing
- Smart home integration
- Task management
- High-level robot behavior
- AI-powered features
- Communication with the ESP32

### ESP32

Responsible for:

- Motor control
- Wheel encoder processing
- Motor speed regulation
- IMU data acquisition
- Battery monitoring
- Low-level hardware communication
- Real-time control loops
- Motor safety mechanisms
- Communication with the Raspberry Pi

### Architecture Overview

```mermaid
flowchart TD
    HA[Home Assistant]
    UI[Remote User Interface]
    DOCK[Charging Station]

    PI[Raspberry Pi 4B]
    ESP[ESP32]

    LIDAR[360° LiDAR]
    CAM[Camera]
    MIC[USB Microphone]
    SPK[USB Speaker]

    IMU[MPU6050 IMU]
    INA[INA226 Power Monitor]

    MD1[DRV8871 Motor Driver L]
    MD2[DRV8871 Motor Driver R]

    M1[Left Motor and Encoder]
    M2[Right Motor and Encoder]

    BAT[3S2P Li-ion Battery]
    BMS[3S BMS]
    CHG[ADM199 Charger]
    BUCK[5V Buck Converter]

    HA <-->|Network| PI
    UI <-->|Network| PI

    PI <-->|Serial Communication| ESP

    LIDAR --> PI
    CAM --> PI
    MIC --> PI
    PI --> SPK

    IMU --> ESP
    INA --> ESP

    ESP --> MD1
    ESP --> MD2

    MD1 --> M1
    MD2 --> M2

    M1 -->|Encoder Feedback| ESP
    M2 -->|Encoder Feedback| ESP

    DOCK --> CHG
    CHG --> BMS
    BMS <--> BAT

    BMS --> BUCK
    BMS --> MD1
    BMS --> MD2

    BUCK --> PI
    BUCK --> ESP
```

## Bill of Materials (BoM)

### Computing & Control

| Qty | Component | Specification / Purpose |
| --- | --- | --- |
| 1 | Raspberry Pi 4 Model B | 4 GB RAM, main computer for navigation and high-level processing |
| 1 | ESP32 NodeMCU | diymore development board, USB-C, CH340, Wi-Fi and Bluetooth |

### Power Supply & Battery Management

| Qty | Component | Specification / Purpose |
| --- | --- | --- |
| 6 | 18650 Li-ion Battery Cell | 3S2P configuration, 11.1 V nominal / 12.6 V fully charged |
| 6 | 18650 Battery Holder | Spring-loaded single-cell holder |
| 1 | 3S BMS | Battery management and protection |
| 1 | Adeept ADM199 | 3S Li-ion USB charging module, 2 A charging current |
| 1 | Charging Pin Connector | Contact-based charging interface for autonomous docking |
| 1 | DC-DC Buck Converter | QIQIAZI, 12/24 V to 5 V, 5 A, with USB port |
| 1 | INA226 | Real-time voltage, current and power monitoring |
| 1 | Main Power Switch | Manual system power on/off control |

### Drive System

| Qty | Component | Specification / Purpose |
| --- | --- | --- |
| 2 | DRV8871 Motor Driver | Brushed DC motor speed and direction control |
| 2 | DC Gear Motor with Encoder | 12 V, 100 RPM, metal gears, integrated encoder |
| 2 | Motor Mounting Bracket | Included with the gear motor set |
| 2 | Drive Wheel | 68 mm diameter |
| 1 | Swivel Caster Wheel | Passive 360° rotating support wheel |

### Sensors & Perception

| Qty | Component | Specification / Purpose |
| --- | --- | --- |
| 1 | WayPonDEV FHL-LD19 LiDAR | 360° 2D scanning, 10 Hz scan rate, up to 12 m range, ROS/ROS2 and C/C++ SDK support |
| 1 | MPU6050 IMU | ICQUANZX GY-521, 6-axis accelerometer and gyroscope, 16-bit ADC, I2C interface |
| 1 | Raspberry Pi Camera | Visual perception and real-time video streaming |

### Audio & Interaction

| Qty | Component | Specification / Purpose |
| --- | --- | --- |
| 1 | Mini USB Speaker | 3 W compact USB soundbar, wired, plug and play |
| 1 | MillSO Mini USB Lavalier Microphone | Omnidirectional condenser microphone, USB interface, 2 m cable |

### Mechanical Components

| Qty | Component | Specification / Purpose |
| --- | --- | --- |
| TBD | 3D-Printed Chassis | Main structural frame |
| TBD | 3D-Printed Housing | Protective and decorative enclosure |
| TBD | 3D-Printed Component Mounts | Mounting solutions for electronic components and sensors |
| TBD | 3D-Printed Cargo Platform | Modular platform for transporting small objects |
| TBD | Fasteners | Mechanical assembly |
| TBD | Wiring and Connectors | Internal electrical connections |

## Technical Specifications

| Parameter | Specification |
| --- | --- |
| Main Computer | Raspberry Pi 4B, 4 GB RAM |
| Microcontroller | ESP32 |
| Drive Configuration | Two-wheel differential drive |
| Motor Type | Brushed DC gear motors with encoders |
| Motor Voltage | 12 V |
| Motor Speed | 100 RPM |
| Wheel Diameter | 68 mm |
| Theoretical Maximum Speed | Approx. 0.34 m/s (1.23 km/h) |
| Battery Type | 18650 Li-ion |
| Battery Configuration | 3S2P |
| Number of Battery Cells | 6 |
| Nominal Battery Voltage | 11.1 V |
| Maximum Battery Voltage | 12.6 V |
| Battery Capacity | TBD |
| Charging Current | 2 A |
| Logic Power Supply | 5 V DC |
| DC-DC Converter Capacity | 5 A |
| LiDAR Field of View | 360° |
| LiDAR Scan Rate | 10 Hz |
| LiDAR Maximum Range | 12 m |
| IMU | MPU6050, 6-axis |
| Localization | LiDAR-based localization and sensor fusion |
| Mapping | 2D SLAM |
| Audio Output | 3 W USB speaker |
| Audio Input | Omnidirectional USB microphone |
| Video Input | Raspberry Pi Camera |
| Connectivity | Wi-Fi and Bluetooth |
| Charging Method | USB and autonomous contact-based charging |
| Target Environment | Indoor |
| Dimensions | TBD |
| Weight | TBD |
| Payload Capacity | TBD |
| Battery Runtime | TBD |

## Software Architecture

The software architecture is designed to be modular, allowing individual components to be developed, tested and replaced independently.

### Proposed Technology Stack

| Component | Technology |
| --- | --- |
| Operating System | Ubuntu Linux |
| Robotics Middleware | ROS 2 |
| Navigation | Nav2 |
| Mapping | SLAM Toolbox |
| Sensor Fusion | robot_localization / Extended Kalman Filter |
| High-Level Programming | Python / C++ |
| Microcontroller Firmware | C++ |
| Microcontroller Communication | USB Serial / UART |
| Smart Home Platform | Home Assistant |
| Smart Home Communication | MQTT / REST API |
| Video Streaming | WebRTC / RTSP |
| Voice Interaction | TBD |
| AI Integration | TBD |
| Mechanical Design | Autodesk Fusion |
| Manufacturing | FDM 3D Printing |

### Software Modules

| Module | Responsibility |
| --- | --- |
| Hardware Controller | Communication with low-level hardware |
| Motor Controller | Motor speed and direction regulation |
| Odometry | Estimation of robot movement |
| Sensor Fusion | Combining encoder and IMU measurements |
| Mapping | Creation and maintenance of indoor maps |
| Localization | Determining the robot's current position |
| Navigation | Path planning and movement execution |
| Obstacle Avoidance | Detection and avoidance of obstacles |
| Battery Manager | Monitoring battery state and charging requirements |
| Docking Manager | Locating and approaching the charging station |
| Task Manager | Scheduling and executing robot tasks |
| Smart Home Interface | Communication with Home Assistant |
| Video Service | Real-time camera streaming |
| Audio Service | Audio input and output |
| Behavior Engine | Managing personality and autonomous behavior |
| Safety Manager | Monitoring and enforcing operational safety |

## Mechanical Design

The mechanical design follows a modular approach with a primarily 3D-printed construction.

### Design Requirements

- Compact footprint
- Low center of gravity
- Stable differential-drive platform
- Easy access to internal components
- Modular and replaceable parts
- Integrated cable management
- Unobstructed 360° LiDAR field of view
- Sufficient airflow for electronic components
- Quiet operation
- Integrated charging contacts
- Removable or extendable cargo platform
- Friendly, recognizable appearance
- Compatibility with consumer-grade FDM 3D printers

## Safety

The robot is intended to operate autonomously in a shared indoor environment.

Planned safety mechanisms include:

- Physical main power switch
- Battery overcharge and over-discharge protection
- Battery short-circuit and overcurrent protection
- Appropriately rated battery fuse
- Communication watchdog
- Automatic motor shutdown on communication loss
- Configurable maximum speed
- Obstacle-aware navigation
- Emergency stop functionality
- Low-battery shutdown
- Charging contact protection
- Motor stall detection
- Safe handling of navigation failures
- Drop-off and stair detection

Autonomous operation must remain supervised until the relevant safety mechanisms have been implemented and tested.

## Development Roadmap

### Phase 1 — Hardware Foundation

- [ ] Design the chassis
- [ ] Assemble the battery pack
- [ ] Implement the power distribution system
- [ ] Install the Raspberry Pi
- [ ] Install the ESP32
- [ ] Mount motors and wheels
- [ ] Connect motor drivers
- [ ] Connect wheel encoders
- [ ] Connect IMU
- [ ] Connect battery monitoring
- [ ] Mount LiDAR
- [ ] Mount camera
- [ ] Install microphone and speaker

### Phase 2 — Low-Level Control

- [ ] Establish Raspberry Pi to ESP32 communication
- [ ] Implement motor control
- [ ] Implement encoder feedback
- [ ] Implement PID-based motor speed control
- [ ] Implement differential-drive kinematics
- [ ] Implement IMU data acquisition
- [ ] Implement battery monitoring
- [ ] Implement communication watchdog
- [ ] Implement emergency motor shutdown
- [ ] Enable manual remote control

### Phase 3 — Autonomous Navigation

- [ ] Set up ROS 2
- [ ] Integrate the LiDAR driver
- [ ] Implement wheel odometry
- [ ] Implement sensor fusion
- [ ] Configure SLAM Toolbox
- [ ] Generate the first indoor map
- [ ] Implement map-based localization
- [ ] Configure Nav2
- [ ] Implement obstacle avoidance
- [ ] Implement waypoint navigation
- [ ] Implement room-based navigation
- [ ] Validate navigation accuracy

### Phase 4 — Autonomous Charging

- [ ] Design the charging station
- [ ] Implement charging contacts
- [ ] Implement battery state-of-charge estimation
- [ ] Implement automatic return-to-dock behavior
- [ ] Implement precise docking
- [ ] Implement charging detection
- [ ] Implement automatic task resumption

### Phase 5 — Smart Home Integration

- [ ] Establish Home Assistant communication
- [ ] Expose robot status
- [ ] Expose battery information
- [ ] Expose navigation status
- [ ] Implement remote navigation commands
- [ ] Implement smart home automation triggers
- [ ] Integrate camera live stream
- [ ] Create a Home Assistant dashboard

### Phase 6 — Object Transportation

- [ ] Design a modular cargo platform
- [ ] Define maximum payload capacity
- [ ] Implement pickup and delivery locations
- [ ] Implement transportation tasks
- [ ] Implement delivery notifications
- [ ] Test transportation between rooms

### Phase 7 — Companion & AI Features

- [ ] Implement sound effects
- [ ] Implement text-to-speech
- [ ] Implement speech-to-text
- [ ] Implement voice commands
- [ ] Implement conversational interaction
- [ ] Implement autonomous idle behavior
- [ ] Develop configurable personality traits
- [ ] Integrate an optional AI agent
- [ ] Implement context-aware smart home interactions

## Proposed Repository Structure

```text
.
├── README.md
├── LICENSE
├── docs/
│   ├── architecture/
│   ├── wiring/
│   ├── assembly/
│   └── setup/
├── hardware/
│   ├── cad/
│   ├── stl/
│   └── electronics/
├── firmware/
│   └── esp32/
├── software/
│   ├── ros2_ws/
│   │   └── src/
│   ├── navigation/
│   ├── docking/
│   ├── perception/
│   ├── audio/
│   ├── behavior/
│   └── smart_home/
├── config/
├── maps/
├── scripts/
├── tests/
└── assets/
```

## Future Extensions

Potential extensions beyond the initial project scope include:

- AI-powered visual object recognition
- Person and pet detection
- Autonomous person following
- Voice-based task assignment
- Natural language navigation commands
- Semantic understanding of rooms and objects
- Household patrol routines
- Additional environmental sensors
- Modular robotic arm or gripping mechanism
- Automated object pickup
- Integration with external AI agents
- Long-term memory and contextual awareness
- Configurable companion personalities
- Custom web-based control interface

## Project Status

**Early development — hardware prototyping and system design.**

The project is being developed incrementally, starting with a reliable mobile platform before introducing autonomous navigation, charging, smart home integration and intelligent companion behavior.

## License

To be determined.
