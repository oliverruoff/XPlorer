# XPlorer · Autonomous Indoor Companion Robot

An open-source DIY robotics project focused on building an autonomous, intelligent and interactive indoor companion robot.

The robot is designed to navigate autonomously through a home, transport small objects, interact with its environment and integrate into an existing smart home ecosystem.

The goal is to create more than just a mobile robotic platform — a useful everyday assistant with a friendly, pet-like personality that feels like a natural part of the household.

## Interactive 3D viewer

[**Download the self-contained XPlorer viewer**](docs/assembly/XPlorer-Konstruktionsverzeichnis.html) using GitHub's **Download raw file** button, then open the HTML in a WebGL-capable browser. It works offline. The base geometry comes from the Xplorer v58 STEP export. Electronics, cable routes, the cover, and the cargo tray are modeled for planning.

Rotate or zoom the model, use the exploded view, or isolate a level with **Solo**. You can hide or fade layers independently. Select a cable in the model or directory to highlight the cable, both components, and their connector positions. The viewer also has a touch layout.

| Assembled design | Exploded view |
| --- | --- |
| [![Assembled XPlorer with front cover, four cargo-tray supports and Pogo inlet](docs/assembly/viewer-assembled.png)](docs/assembly/viewer-assembled.png) | [![Exploded model showing the electronics and cable routes on each level](docs/assembly/viewer-exploded.png)](docs/assembly/viewer-exploded.png) |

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
    DOCK[Magnetic Pogo Dock]
    USBIN[USB-C Charging Inlet]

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
    FUSE[Main Fuse]
    SW[Main Switch]

    HA <-->|Network| PI
    UI <-->|Network| PI

    PI <-->|USB Serial and ESP32 Power| ESP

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

Dimensions are in millimetres. Board footprints come from the supplied dimension images, the STEP assembly, or prototype measurements. Mounting holes, plug overhangs, and fit at the cable exits still need to be checked on the physical parts. Click a photo to enlarge it.

### Level 1 · Chassis, drive and battery

| Qty | Component | Reference dimensions and purpose | Photo |
| --- | --- | --- | --- |
| 1 | Printed chassis and 2 wheel covers | Chassis STEP envelope approximately 225 × 225 × 45.75. The lower front slot takes the magnetic dock connector. | <a href="docs/hardware/photos/assembled-base.jpg"><img src="docs/hardware/photos/assembled-base.jpg" alt="assembled base photo" width="124"></a> |
| 2 | 12 V encoder gearmotor and mounting bracket | 100 rpm nominal. The bracket and motor are included in the [motor kit](https://www.amazon.de/dp/B08HNF23VM). Verify encoder pinout and signal levels against the actual motors. | <a href="docs/hardware/photos/encoder-motor-and-wheel.jpg"><img src="docs/hardware/photos/encoder-motor-and-wheel.jpg" alt="encoder motor and wheel photo" width="124"></a> |
| 2 | Drive wheel | Wheel model in STEP is approximately Ø68.5. The motor kit lists Ø65 wheels. Measure the installed tires before setting odometry or checking wheel clearance. | [Motor and wheel close-up](docs/hardware/photos/encoder-motor-and-wheel.jpg) |
| 1 | Rear swivel caster and mount | Passive rear support. The caster and mount are present in the STEP assembly. | [Assembled base](docs/hardware/photos/assembled-base.jpg) |
| 6 | 18650 Li-ion cells | Three pairs of parallel cells in series (3S2P), 11.1 V nominal and 12.6 V when fully charged. Cell model and capacity are to be specified. | |
| 6 | 18650 spring holders | The holder reference bodies in STEP are 21 × 76 × 20 each. | <a href="docs/hardware/photos/18650-holders.jpg"><img src="docs/hardware/photos/18650-holders.jpg" alt="18650 holders photo" width="124"></a> |
| 1 | Magnetic Pogo connector | [Three positions, 2.3 mm pitch](https://www.amazon.de/dp/B0CFL97HQN). The STEP chassis slot is about 15.75 × 5. The middle contact is spare in the current layout. | |

### Level 2 · Power and motion control

| Qty | Component | Reference dimensions and purpose | Photo |
| --- | --- | --- | --- |
| 1 | Printed electronics shell | Imported from STEP. Floor at Z 48.75, upper rim at Z 95.75, and an approximately Ø35 cable pass-through. | |
| 1 | ESP32 NodeMCU with CH340 | 54 × 27 × 13 with headers. USB-C protrudes 1.6 past the board edge. Runs motor and encoder control and reads both I²C sensors. | <a href="docs/hardware/photos/esp32.jpg"><img src="docs/hardware/photos/esp32.jpg" alt="esp32 photo" width="124"></a> |
| 2 | DRV8871 breakout | Identical 25 × 21.5 boards. One H-bridge per drive motor. Header and terminals add to the installed envelope. | <a href="docs/hardware/photos/drv8871.jpg"><img src="docs/hardware/photos/drv8871.jpg" alt="drv8871 photo" width="124"></a> |
| 1 | GY-521 / MPU6050 | 20.3 × 15.7 board and approximately 10 high with header. Six-axis IMU on I²C. | <a href="docs/hardware/photos/gy521.jpg"><img src="docs/hardware/photos/gy521.jpg" alt="gy521 photo" width="124"></a> |
| 1 | INA226 current monitor with R002 shunt | 26 × 22 × 14 body including terminal blocks. Senses voltage and load current and reports over I²C. Confirm the module's terminal polarity and current limit. | <a href="docs/hardware/photos/ina226.jpg"><img src="docs/hardware/photos/ina226.jpg" alt="ina226 photo" width="124"></a> |
| 1 | HW-375 BMS | 3S board marked 20 A. Approximate 59 × 20 footprint and measured height 5. The markings do not establish a safe continuous current for the assembled robot. | <a href="docs/hardware/photos/hw375-bms.jpg"><img src="docs/hardware/photos/hw375-bms.jpg" alt="hw375 bms photo" width="124"></a> |
| 1 | Adeept ADM199 charging module | 37 × 17 footprint including the shown USB-C end. Confirm the actual VIN range, charging current and required input power. | <a href="docs/hardware/photos/adm199.jpg"><img src="docs/hardware/photos/adm199.jpg" alt="adm199 photo" width="124"></a> |
| 1 | QIQIAZI 5 V buck converter | 63 × 30 footprint. Nominal 5 A module rating. Check the output with the Pi, peripherals and drive system under load. | <a href="docs/hardware/photos/five-volt-buck.jpg"><img src="docs/hardware/photos/five-volt-buck.jpg" alt="five volt buck photo" width="124"></a> |
| 1 | Round main power switch | Ø22.3 mounting cutout and 25 depth to the terminals. Select or verify its DC rating. | <a href="docs/hardware/photos/main-switch.jpg"><img src="docs/hardware/photos/main-switch.jpg" alt="main switch photo" width="124"></a> |
| 1 | Main fuse and holder | Reserved in the viewer. Part and fuse rating remain open pending measured motor startup current and the final wire and contact ratings. | |
| 1 | USB-C charging inlet | Planned behind a service flap. The current model routes it and the Pogo input in parallel to ADM199 VIN/GND. | |
| — | Wiring and inter-level connectors | The viewer shows insulated splices and candidate positions for the harness connectors. Connector series, wire gauges, retention and strain relief remain open. | |

### Level 3 · Compute, camera and audio

| Qty | Component | Reference dimensions and purpose | Photo |
| --- | --- | --- | --- |
| 1 | Raspberry Pi 4 Model B, 4 GB | 85 × 56 PCB and 58 × 49 mounting pitch. Receives regulated 5 V and connects to the ESP32 over USB serial. [Mechanical drawing](https://pip.raspberrypi.com/categories/559-mechanical) | <a href="docs/hardware/photos/raspberry-pi-4b.jpg"><img src="docs/hardware/photos/raspberry-pi-4b.jpg" alt="raspberry pi 4b photo" width="124"></a> |
| 1 | CSI camera module | Measured 39 × 39 × approximately 26 including lens. The 100 mm ribbon cable runs to the Pi. The camera is behind a window in the proposed cover. | <a href="docs/hardware/photos/csi-camera.jpg"><img src="docs/hardware/photos/csi-camera.jpg" alt="csi camera photo" width="124"></a> |
| 1 | USB speaker | [100 × 25 × 45 speaker assembly](https://www.amazon.de/dp/B0GSJXM2KD), mounted behind the cover grille. | |
| 1 | MillSO USB lavalier microphone | [USB microphone](https://www.amazon.de/dp/B0DFY8Q4NT) with a 2 m cable. The viewer shows the spare cable coiled under the cover. | |
| 1 | LD19 USB adapter | Measured 40 × 20.15 × approximately 9. The sensor lead is 100 mm and the USB lead is 130 mm. | [Sensor and adapter photo](docs/hardware/photos/ld19-and-usb-adapter.jpg) |
| 1 | Upper carrier and removable cover | Design proposal following the STEP shell outline. The cover encloses the electronics, camera and speaker. | |

### Levels 4 and 5 · LiDAR and cargo tray

| Qty | Component | Reference dimensions and purpose | Photo |
| --- | --- | --- | --- |
| 1 | WayPonDEV FHL-LD19 LiDAR | 38.59 × 38.59 × 33.50. Centered at X = 0 and Y = 0. The nominal 360° scan is partially obstructed by the tray supports. [LD19 datasheet](https://raw.githubusercontent.com/May-DFRobot/DFRobot/master/LD19_Datasheet_v2.5.pdf) | <a href="docs/hardware/photos/ld19-and-usb-adapter.jpg"><img src="docs/hardware/photos/ld19-and-usb-adapter.jpg" alt="ld19 and usb adapter photo" width="124"></a> |
| 1 | Printed cargo tray | Follows the chassis outline. The proposed base is 4 thick and the retaining rim is 9 high. Payload capacity is open. | |
| 4 | Black tubular tray supports | Ø20 outside diameter × 50 high. The 2 mm wall is a modeling assumption. At 88 mm from the LiDAR center, each support masks about 13° in the model. | |

### Charging and wiring status

The viewer documents the current layout. The USB-C inlet and Pogo contacts share the ADM199 input. This places voltage on both inlet connections when either source is attached. Before powering the build, verify the ADM199 input and the actual Pogo polarity and current rating, and check for exposed-contact shorts and USB-C backfeed. USB-C input behavior is covered by the [USB-IF functional test specification](https://www.usb.org/sites/default/files/USB%20Type%20C%20Functional%20Test%20Specification%202023%2002%2023.pdf).

Motor wire order, encoder supply and GPIO assignments must be verified on the physical parts and firmware. Cable geometry in the viewer is a routing reference. The CSI route uses approximately 94 mm of the 100 mm cable in the model, so that connection has limited assembly slack.

## Technical Specifications

| Parameter | Specification |
| --- | --- |
| Main Computer | Raspberry Pi 4B, 4 GB RAM |
| Microcontroller | ESP32 |
| Drive Configuration | Two-wheel differential drive |
| Motor Type | Brushed DC gear motors with encoders |
| Motor Voltage | 12 V |
| Motor Speed | 100 RPM |
| Wheel Diameter | Approx. 68.5 mm in STEP. Installed diameter to be measured. |
| Theoretical Maximum Speed | Approx. 0.34 m/s (1.23 km/h) |
| Battery Type | 18650 Li-ion |
| Battery Configuration | 3S2P |
| Number of Battery Cells | 6 |
| Nominal Battery Voltage | 11.1 V |
| Maximum Battery Voltage | 12.6 V |
| Battery Capacity | TBD |
| Charging Current | Verify on the actual ADM199 setup |
| Logic Power Supply | 5 V DC |
| DC-DC Converter Capacity | 5 A nominal module rating |
| LiDAR Field of View | 360° nominal. Four tray supports mask about 13° each in the model. |
| LiDAR Scan Rate | 10 Hz |
| LiDAR Maximum Range | 12 m |
| IMU | MPU6050, 6-axis |
| Localization | LiDAR-based localization and sensor fusion |
| Mapping | 2D SLAM |
| Audio Output | 3 W USB speaker |
| Audio Input | Omnidirectional USB microphone |
| Video Input | CSI camera with a 39 × 39 mm board |
| Connectivity | Wi-Fi and Bluetooth |
| Charging Method | USB-C or magnetic Pogo contacts in the current design |
| Target Environment | Indoor |
| Chassis Footprint | Approx. 225 × 225 mm |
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
