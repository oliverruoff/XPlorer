# XPlorer commissioning status

## Drive blocker · 2026-12-06

The right motor driver on the assembled XPlorer is defective. Before implementing, enabling, or testing motor movement on the physical robot, obtain explicit confirmation from the user that they replaced the defective right driver. Keep ESP32 motor PWM disabled and the dashboard hardware backend locked against motion until then. After confirmation, follow the hardware commissioning steps below before enabling drive operation.

Snapshot taken on 2026-12-04 before further wiring and soldering. See the [software setup](software.md), [specification](../../spec.md) and [construction viewer](../assembly/XPlorer-Konstruktionsverzeichnis.html).

## Running on the Pi

- Raspberry Pi OS Lite 64-bit, Debian 13, on the Pi 4. The LAN dashboard runs at `http://xplorer.local:8080` and `xplorer-web.service` starts at boot. Application files live under `/home/xplorer/xplorer-software` and the private service configuration under `~/.config/xplorer/web.env`.
- Host camera, saves from the live feed, microphone recording, speaker playback and local Vosk transcription were exercised on the Pi. The LAN camera test measured around 10 fps at 640 × 480 with the ROS stack waiting for sensor data.
- The current nonverbal voice uses low, smoothly connected pitch contours and a separate 82 ms wake acknowledgement. The latest sound tests verify the rising question and falling sad contour. Local wake detection is enabled. Verification of a naturally spoken “Explorer” through to its audible acknowledgement remains open.
- The Pi SDK started with 23 tools. A provider and suitable credentials are still needed for live chat and image analysis. Credentials and generated media remain local.
- The ARM64 `xplorer-ros` image was built on the Pi. The bench run started the ROS bridge, EKF and SLAM Toolbox. Its container was stopped afterward. The LD19 support mask was checked in the Pi ROS container with synthetic returns from all four CAD poles. Raw returns remained visible on `/scan_raw`, and the tested pole returns were removed from `/scan`.
- The ESP32 firmware builds. The dashboard hardware backend is read-only and the firmware build keeps motor PWM disabled pending bench commissioning.

## After wiring

1. Confirm power rails, USB enumeration and device IDs. Record the ESP32 and LD19 paths from `/dev/serial/by-id` and check ALSA device names. Check the drive, encoder, IMU and power telemetry with motor output disabled.
2. Measure wheel calibration and sensor transforms. Compare stationary `/scan_raw` and `/scan` on the real LD19 with the four supports in place. Check an object in front of a support and one just outside its shadow.
3. Commission the watchdog, stop behavior, physical obstacle sensing and drop-off protection before enabling supervised motor tests. Real mapping, Nav2 and AMCL integration, docking and the independent 5 cm acceptance remain open.
4. Say “Explorer” near the actual microphone and verify the acknowledgement is heard before commissioning voice interaction. Configure the model provider separately to test chat and photo analysis.

Before removing power, shut down cleanly with `ssh -t xplorer@xplorer.local "sudo poweroff"` and wait for the Pi to finish halting. Disconnect power before soldering.

## Verification to reproduce

```sh
npm ci
npm run build
npm test
python -m unittest discover -s tests -p test_ros.py
npx playwright install chromium
npm run test:browser
pio run -d firmware/esp32
```

For the current sound previews, run `node scripts/export-sounds.ts data/sound-preview/current`. This reconstructs the individual WAVs and the combined listening sample from the versioned synth. The previous hardware bench measurements and startup commands are in the [software setup](software.md).
