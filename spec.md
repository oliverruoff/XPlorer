# XPlorer software specification

## Product

XPlorer is a small indoor companion robot. Its Pi Coding Agent understands chat and voice commands, remembers named places and movements, and can initiate simple pet-like activities. The robot hosts its own control interface and can be driven over the local network during an internet outage.

## Runtime architecture

| Component | Technology and responsibility |
| --- | --- |
| Browser | React and TypeScript. Dashboard, chat, manual controls, map setup and editing, and voice settings. |
| Web server and agent | Node.js and TypeScript on the Raspberry Pi 4. Fastify serves the browser and authenticated LAN API. The embedded Pi Coding Agent SDK manages conversations and typed tool calls. |
| Robotics | ROS 2 Jazzy with SLAM Toolbox for mapping, Nav2 for path planning, and AMCL for pose tracking on a selected map. Project-specific ROS nodes handle cross-floor relocalization, motion arbitration, and docking. |
| ROS adapter | A Python `rclpy` process exposes robot state and commands through a private local API. ROS actions carry long-running jobs and cancellation. The browser and Pi tools use the same command service. |
| Media | Host-side capture from the CSI camera and USB microphone, with playback through the USB speaker. Start with a low-resolution MJPEG feed and benchmark it alongside navigation on the Pi 4. |
| Motor controller | ESP32 firmware in C++. USB serial carries bounded drive setpoints and reports encoder, IMU, power, and fault telemetry. A firmware watchdog stops the motors when setpoints expire. |
| Storage | Local SQLite for floors, map revisions, annotations, named motions, and settings. Store map grids and serialized SLAM data in revisioned files referenced by the database. Keep physical state separate from chat history. |

Keep the installed 64-bit Raspberry Pi OS as the host. Run the ROS stack in an Ubuntu 24.04 ARM64 container as the initial deployment target. Grant access to the required serial devices and validate startup, resource use, and concurrent media and ROS operation on the actual Pi. Keep ROS and the robot command API private to the robot. The browser connects to `xplorer.local` on the home network.

References for the selected components are the [Pi SDK](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/sdk.md), [SLAM Toolbox](https://github.com/SteveMacenski/slam_toolbox), and [Nav2](https://github.com/ros-navigation/navigation2).

## Dashboard and driving modes

The dashboard displays live video, sensor readings and freshness, battery estimate, voltage, current, charging state, active floor, position, heading, current job, and an always-visible Stop control. The map shows rooms, points of interest, keep-out zones, and the dock. Chat streams responses and shows job progress independently of the assistant's text. Use HTTP for configuration and job requests, and a WebSocket for live state, chat events, and manual driving.

- **Remote** gives the authenticated browser exclusive driving control through hold-to-drive input and an expiring command lease. Releasing the control or losing the connection stops the robot.
- **Autonomous** allows agent-requested jobs and configured companion activities. Activities run within allowed areas and yield to user commands, battery handling, and Stop.
- **Map Setup** is a browser-initiated session with manual driving and live mapping. Setup excludes autonomous driving.

Only one source owns motion at a time. Switching modes cancels and stops the previous motion before handing over control. Provider unavailability cancels autonomous motion and falls back to Remote. The LAN dashboard, video, telemetry, stored maps, and manual control stay available. Recovery requires an explicit switch back to Autonomous, and queued motion is discarded. The ROS motion supervisor and firmware enforce stop conditions independently of the web and agent runtime. Autonomous driving requires working obstacle and drop-off protection appropriate to the operating area.

## Multi-floor map setup

1. In the authenticated browser editor, create or select a floor and start a mapping session. Drive the robot through the accessible rooms while SLAM Toolbox combines LD19 scans with encoder and IMU odometry into a live occupancy grid.
2. Save the map as a draft. In the editor, draw and name room polygons with reachable arrival points, draw circular points of interest, and draw keep-out polygons. A command such as “go to the living room couch” resolves to a reachable free pose inside the saved radius. Return a blocked result if the radius contains no reachable pose.
3. Explicitly activate the draft in the browser. Each floor has its own active revision and recoverable prior revisions. Interrupted or discarded setup leaves the active map usable. Publish the grid and annotations together. When remapping changes the coordinate frame, align and review old annotations before reusing them.

Persist room labels, POIs, named poses, keep-out zones, and any dock against a floor and map revision. The editor can add floors such as Ground Floor and Upstairs. The user carries the robot between floors. Agent tools may propose room or zone annotations for review in the browser. A typed or spoken request can link to the setup screen. Starting capture and activating or replacing a map require direct browser actions, enforced by the command service.

## Localization and recovery after being moved

The final accuracy target is a horizontal error of **5 cm or less** for both the reported position and the actual stopping position at designated precision targets on commissioned floors. Verify these separately against independent physical references. Test localization during normal operation and after the robot has been carried and successfully relocalized. Define a separate angular tolerance from the needs of each task.

Use the LD19, encoder odometry, and IMU for floor-scale navigation. Calibrate wheel geometry and sensor alignment before measuring accuracy. Add fixed visual references and slow final alignment at precision targets where map-based positioning alone falls outside tolerance. Qualify station docking separately by successful engagement and confirmed charging.

- Track position as floor, map revision, x, y, and heading with uncertainty. Fuse wheel odometry and IMU for short-term motion, and use LiDAR map matching for global correction.
- Detect possible relocation through handling signals and persistent disagreement between scans, odometry, and the active map. Invalidate the pose and stop any navigation job. Run stationary recovery automatically where appropriate. Any recovery motion requires authorization under the current mode.
- Compare several stationary scans against the active map revision of every saved floor. A project-specific relocalization node searches and scores floor and pose hypotheses. Use AMCL to track the winning pose once the floor and initial pose have been established.
- If more observations are needed, permit a slow turn or a short displacement only when the swept footprint is verified clear, drop-off sensing is available, and the motion respects keep-out zones across plausible poses. Otherwise use stationary scans or request user help.
- Accept a result only when successive observations give a sufficiently distinct and stable match. Publish the floor, position, and heading and update the browser map. If floors or poses remain ambiguous, show the candidate floors and allow the user to select a floor or supply an approximate pose as a hint. Gate navigation until the resulting pose is verified. Interrupted trips require a fresh command.

## Pi tools

Implement one native TypeScript file per tool in `software/agent/tools/`. Register the tools through the Pi SDK and validate their arguments again at the local command service. Give the deployed companion session only the robot tools it needs. Each movement tool returns a job ID and progress or a terminal result such as completed, blocked, cancelled, or localization required. Pi reports success from the observed result.

| File | Contract |
| --- | --- |
| `get-robot-status.ts` | Read telemetry, battery, pose confidence, mode, and current job. |
| `relocalize.ts` | Request recovery with an optional floor hint. Report the verified pose or an unresolved result. |
| `drive-distance.ts` | Drive a signed distance in metres and report the actual displacement. |
| `navigate-to.ts` | Resolve a named room, pose, or POI and navigate on the current floor. Report an ambiguity or floor mismatch when applicable. |
| `remember-position.ts` | Save the verified current pose and heading under a name. |
| `remember-movement.ts` | Save a recorded sequence of movement segments under a name. |
| `replay-movement.ts` | Replay a saved sequence through the current motion checks. |
| `create-zone.ts` | Propose a named room or keep-out polygon using explicit map geometry. Apply it after review in the browser. |
| `dock.ts` | Run the dock approach and report confirmed charging or failure. |
| `set-wake-word.ts` | Optionally stage a supported wake word for testing and confirmation. |

## Voice, personality, and charging

- Run wake-word detection locally with **Explorer** as the default. After a short acknowledgement tone, capture the utterance and pass its transcript to the same Pi session as browser chat. Pause detection during robot playback and suppress the acknowledgement tone from transcription. “Come here” needs a known or user-selected target, so ask where if the target is unresolved.
- Expose wake-word configuration and a detection test in browser settings. Retain the current word until the candidate works and the user confirms it. Validate a wake-word engine on the Pi before deciding whether user-entered words require enrollment or must come from a supported list. Wake detection is local. Speech recognition and model backends are separate choices.
- Store personality and permitted routines apart from maps and motions. Use original expressive tones and brief spoken responses. Let the robot initiate activities such as a greeting or a short loop in a permitted area while it is idle in Autonomous.
- Store an approach pose and dock reference on the appropriate floor. Navigate to the approach pose, then use a camera-visible marker for low-speed alignment with the magnetic contacts. Verify electrical charging before declaring success. Bound retries and stop on failure. Choose and test the charging confirmation signal on the actual hardware. Trigger a low-battery dock trip locally when Autonomous is enabled and there is a reachable dock on the current floor. Otherwise show a request for help.

## Delivery and acceptance

1. **Companion and controls.** Run the web dashboard with live camera, telemetry, and Pi chat. Exercise tools against a simulator, then verify low-speed manual driving, the ESP32 watchdog, and internet and browser disconnect behavior on hardware.
2. **Mapping and navigation.** Map one floor from the browser, name rooms and circular POIs, test keep-out zones, and verify that cancelled or interrupted mapping leaves the old revision active. Repeat with a second floor.
3. **Relocalization and precision.** Test rotation in place, carrying the robot to another room, transfer to another floor, and visually similar floor layouts. Verify floor, position, and heading against measured references. Repeat approaches to precision targets from multiple positions and headings. Record localization error, endpoint error, maximum error, and the fraction of attempts within 5 cm. Report failed and ambiguous attempts alongside successful runs. On ambiguous scenes, verify that navigation remains gated and the web hint works. Establish recovery-time limits from hardware trials.
4. **Voice, docking, and companion behavior.** Test hands-free prompts, wake-word changes and playback feedback. Verify repeated docking from different approach poses and distinguish electrical charging from mechanical contact. Confirm that spontaneous activity yields to operator control and pauses on a fault.
