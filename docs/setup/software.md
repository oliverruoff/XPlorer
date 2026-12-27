# XPlorer software bring-up

## Local simulator

Install Node.js 24 and Python 3. Run from the repository root.

```powershell
npm ci
npm run build
npm test
python -m unittest discover -s tests -p test_ros.py
npx playwright install chromium
npm run test:browser
./scripts/start-simulator.ps1
```

Open http://127.0.0.1:8080 and enter the dashboard password `alf-e`. On Linux run `npm start`.

In **Map setup**, select a floor, start capture, save a draft and activate it. **Relocalize** establishes a simulated pose. Draw annotations in the draft editor and activate the resulting revision when ready. Older revisions remain selectable. Simulated floors begin with the same deterministic occupancy grid, so supply a floor hint if several active floors match. Hold a drive button to move in Remote and release it to stop. The Stop button also cancels a running job.

| Variable | Purpose |
| --- | --- |
| `XPLORER_BACKEND` | Select `simulator` or `hardware`. |
| `XPLORER_DATA` | SQLite and immutable map grids. Defaults to `data`. Use a separate directory for each backend. |
| `XPLORER_HOST`, `XPLORER_PORT` | Defaults to `127.0.0.1:8080`. Set `0.0.0.0` for direct LAN access. |
| `XPLORER_SECURE_COOKIE=1` | Enable for HTTPS deployment. |
| `XPLORER_CHAT=pi` | Use Pi SDK chat with provider credentials in the environment or the isolated `data/chat/agent` directory. Simulator chat is model-free. |
| `XPLORER_CAMERA=1` | Share 640 × 480, 10 fps MJPEG from host `rpicam-vid` with both mounting flips. |
| `XPLORER_ROS_SOCKET` | Private Unix telemetry socket path on both processes. |
| `XPLORER_CPU_LIMIT=1` | Pi 4 only. Install `deploy/xplorer-standby.conf` as `/etc/systemd/system/xplorer-web.service.d/standby.conf` and reload systemd. The drop-in sets this flag, gives the xplorer group write access to the CPU frequency ceiling while the service runs and restores 1500 MHz on stop. |
| `XPLORER_LIDAR_RELAY=1` | For an active-high relay on BCM GPIO 17 that switches only LiDAR power. Install `deploy/xplorer-lidar-relay.conf` as `/etc/systemd/system/xplorer-web.service.d/lidar-relay.conf` and reload systemd. This takes precedence over `XPLORER_USB_HUB`. The LiDAR is powered off in both standby modes; the saved `/settings` switch controls whether it powers up in active mode. |
| `XPLORER_USB_HUB=1` | For the robot wired with an active-high hub relay on BCM GPIO 17. Install `deploy/xplorer-usb-hub.conf` as `/etc/systemd/system/xplorer-web.service.d/usb-hub.conf` and `deploy/99-xplorer-usb-hub.rules` in `/etc/udev/rules.d/`. Reload udev rules and re-trigger the add event for USB device `1-1.3` before starting the dashboard. Install and enable the ROS restart path/service from `deploy/`. Keep boot storage and the ESP32 on unswitched ports. When entering deep standby, Linux deauthorizes the external hub before cutting its power. On wake, the dashboard restores power, authorizes the hub, waits for the LiDAR USB serial adapter and restarts the ROS service before enabling drive. |
| `XPLORER_PI_TERMINAL=1` | Replace the chat panel with the interactive Pi CLI. The terminal requires a matching browser origin. |
| `XPLORER_MIXER_CARD` | ALSA speaker card ID with a PCM mixer. The dashboard persists the volume and restores it at service startup. |

For the robot's Jieli speaker and Generic USB Audio microphone, install `deploy/99-xplorer-audio.rules` in `/etc/udev/rules.d/`. Run `sudo udevadm control --reload-rules`, `sudo udevadm trigger --action=add --subsystem-match=sound --sysname-match='card[0-9]*'` and `sudo udevadm settle`. Confirm the IDs with `aplay -l` and `arecord -l`, then set `XPLORER_SPEAKER=plughw:CARD=XPlorerSpeaker,DEV=0`, `XPLORER_MIXER_CARD=XPlorerSpeaker` and `XPLORER_MIC=plughw:CARD=XPlorerMic,DEV=0` in the dashboard environment and restart the service.
| `XPLORER_IMU_REST` | Measured resting acceleration as x,y,z in m/s². The 3D arrow subtracts this reference. |
| `XPLORER_VOICE=1` | Start local wake detection. Set `XPLORER_VOSK_MODEL` to the English model directory and optionally `XPLORER_VOSK_MODEL_DE` to the German model directory. Use small Vosk models that support custom wake-word grammars. |

Direct HTTP is available for trusted LAN bring-up. For routine shared-network use, run HTTP and WebSocket behind the same HTTPS origin. The browser cookie is scoped to the same site, and the server checks browser API origins.

Open the dashboard and click **Open Pi** to run `/login` or `/model`. The CLI starts in the deployed project directory and shares the dashboard's private Pi agent directory. The 3D arrow shows the difference from the measured resting acceleration and is hidden below 0.30 m/s². The charts show the last 20 seconds of raw MPU6050 acceleration and Z-axis rotation. The overlay assumes the sensor axes are aligned with the robot and a change in tilt affects the result.

The dashboard launches Pi with the XPlorer extension, which adds the robot identity and calls the same robot and media tools used by the dashboard through a private loopback endpoint. Open a new terminal session after deploying extension changes.

## Robot skills

Use **Settings → Skills** with the Pi provider. Deploy `software/skills` alongside the server and install `sudo apt install python3 python3-requests` on Debian (also required for the integration tests). The bundled Home Assistant and Memory skills are from `oliverruoff/mySkills` at `9468070`; their license is included. The Pi terminal and voice/text chat use the same `robot_skill` tool, not unrestricted filesystem or shell access. Saved changes apply on the next call without restarting Pi. Disabling a skill does not erase its data, prior chat context or cancel calls already in progress.

Memory starts enabled and uses `XPLORER_DATA/memory`. Home Assistant starts disabled. Enter a long-lived token for a dedicated limited account, optionally override `http://homeassistant.local:8123`, enable, save and test the saved connection. A server change requires re-entering the token. Use a trusted network and HTTPS. Anyone within microphone range can request actions; tool results can reach the model and logs. Prefer authenticated dashboard mode. Protect `XPLORER_DATA/skills.json` and backups: values are stored unencrypted with file mode 0600, not returned in the dashboard catalog or placed in the global process environment.

Import an instruction-only `SKILL.md` or ask the Pi terminal to propose one, then refresh Skills and review before enabling. Use YAML `name`, `description` and optional `metadata: {requiredEnv: [SERVICE_TOKEN], optionalEnv: [SERVICE_URL]}`. Without metadata, names from fenced `env` examples are treated as required. Never embed actual credentials. Only trusted scripts installed by the robot administrator at `software/skills/runners/<skill-name>.py` can use custom variables. Runners receive isolated Python 3, CLI arguments without a shell and the skill's own environment. Validate arguments and never print secrets. Runners execute as the robot service user, not in a sandbox. The dashboard and agent cannot upload executable scripts.

## Nonverbal voice and media tools

Open **Robot sounds and media** to compare the cues in your browser or play one on the Pi speaker. The same synthesized timbre is used for all cues and the wake acknowledgement. Chat replies remain visible when spoken playback is off.

| Cue | Intended reading |
| --- | --- |
| Greeting, happy, success | A soft two-part hello, a bright swell, a smooth rise and settled finish |
| Playful, surprised | Two round little calls, one quick lift that settles |
| Thinking, confused | Two low gentle calls, one sustained rising question |
| Annoyed, angry, sad | Two restrained grumbles, a firmer forward rise, a single soft falling sigh |
| Attention | A longer two-part call to get someone's attention |
| Wake-word acknowledgement | A separate two-part chirp as soon as the wake worker recognizes Explorer |

| Tool | Purpose |
| --- | --- |
| `get_media_capabilities` | Read configured camera/audio access, transcription availability and limits |
| `express_mood` | Play a named nonverbal vocalization |
| `take_photo`, `analyze_photo` | Capture one fresh JPEG from the shared camera stream and pass a chosen JPEG with a question to the active vision-capable model |
| `record_audio`, `transcribe_audio` | Capture 1–10 seconds of mono WAV and optionally transcribe it locally with Vosk |
| `play_audio` | Play an existing recording by ID through the local speaker |
| `list_media`, `delete_media` | Discover and remove temporary media by ID |
| `stop_robot`, `get_job`, `list_places`, `list_movements` | Stop motion, inspect jobs, and discover saved targets and movements |

Photo and audio bytes are held in memory for up to 30 minutes, with a 20-item limit. Restarting clears them. The file and media endpoints use the LAN dashboard session. Playback pauses wake detection, and the dashboard Stop control cancels active local audio as well as motion. Local media controls work with the chat provider disabled. A photo is sent to the configured model when the Pi agent calls the vision tool. Microphone transcription uses `XPLORER_VOSK_MODEL` and `XPLORER_VOICE_PYTHON`.

On the Pi, a browser test kept the live image open while capturing a fresh photo, played the confused cue through ALSA, recorded one second, played the recording, and completed local transcription. A separate Pi test verified that the wake worker releases the microphone for an explicit recording and resumes afterward. The Pi SDK initialized with 23 tool modules. A live vision-provider call and a listening test with people are still pending.

## Pi hardware bring-up

Use Raspberry Pi OS on the host. Build the dashboard with Node.js 24 and run it with `XPLORER_BACKEND=hardware` and a dedicated data directory. Install ARM64 Node dependencies on the target. Check `rpicam-vid`, `arecord -l`, `aplay -l` and `/dev/serial/by-id` on the Pi.

Build the ROS container from `software/ros` on ARM64. The bridge publishes `/scan`, `/scan_raw`, `/imu/data_raw`, `/encoder_counts` and `/power`. It can start without serial devices while awaiting assembly.

```sh
docker build -t xplorer-ros software/ros
mkdir -p "$PWD/data-hardware/run"
docker run --rm --network none \
  --user "$(id -u):$(id -g)" \
  --mount "type=bind,src=$PWD/data-hardware/run,dst=/run/xplorer" \
  -e ROS_LOG_DIR=/tmp/xplorer-logs -e XPLORER_ROS_SOCKET=/run/xplorer/ros.sock xplorer-ros
```

For attached devices add one `--device HOST_PATH:/dev/xplorer-lidar` or `--device HOST_PATH:/dev/xplorer-esp` and set `XPLORER_LIDAR=/dev/xplorer-lidar` or `XPLORER_ESP=/dev/xplorer-esp` accordingly. Add the serial group ID with `--group-add` if needed. Point the Node process at the socket on the host. After an abrupt stop, the bridge checks and reclaims its stale socket on the next launch.

The `esp32dev` firmware supports hold-to-drive control from Overview, Easy and Sensors for all dashboard users. Browser release or disconnect ends the command; the ROS bridge and ESP32 have independent command timeouts. Manual control requires an operator and does not provide automatic obstacle or drop-off avoidance.

For stationary LiDAR commissioning before measuring the mounting transform, set `XPLORER_LIDAR_RAW_ONLY=1`. The bridge publishes `/scan_raw` and suppresses `/scan` in this mode. Remove this setting and supply the measured `XPLORER_LASER_TF` to enable filtered scans.

To enable hardware map capture, run the ROS container with `ros2 launch /opt/xplorer/bringup.launch.py` and omit `XPLORER_LIDAR_RAW_ONLY`. Supply `XPLORER_WHEEL_CALIBRATION` as signed left and right metres per encoder tick and positive track width in metres. Supply `XPLORER_LASER_TF` and `XPLORER_IMU_TF` as measured comma-separated x, y, z, yaw, pitch and roll offsets relative to `base_link`, in metres and radians. This launches the bridge, wheel/IMU EKF and SLAM Toolbox. Keep the same private socket mounted for the web dashboard. Enable `XPLORER_CAMERA=1` for the live driving view.

The installed robot currently uses these provisional values:

```sh
XPLORER_WHEEL_CALIBRATION=0.00008640553,-0.00008452192,0.180
XPLORER_LASER_TF=-0.0665,0,0.15775,-1.53589,0,0
XPLORER_IMU_TF=0,0,0,0,0,0
```

The encoder scales come from three measured 1 m runs; the track width comes from an overhead photo of a turn. The laser position is from the axle and scan-plane geometry in STEP v102; the yaw comes from a scan of a target placed across the robot's forward direction. The planar EKF uses only the IMU's vertical gyro axis. Real sensors produced a live grid and pose while stationary; loop closure and accuracy while driving still need a floor trial.

### LD19 tray support mask

The embedded Fusion v102 STEP tessellation in the [construction viewer](../assembly/XPlorer-Konstruktionsverzeichnis.html) was intersected with its modeled scan plane at CAD Z = 173.75 mm. The poles span Z = 143.75–179.75 mm and have a 24.00 mm outside diameter there. The modeled LiDAR center is CAD X/Y = (0, 0). The CAD camera side is negative Y. Forward is ROS +x, and left is ROS +y.

| STEP solid | CAD center X, Y (mm) | Axis-to-axis (mm) | Nearest surface (mm) | Nominal shadow in robot frame |
| --- | --- | ---: | ---: | ---: |
| pole 1, front right | −83.64987, −86.47343 | 120.31 | 108.31 | −49.77° to −38.32° |
| pole 2, front left | +83.64987, −86.47343 | 120.31 | 108.31 | +38.32° to +49.77° |
| pole 3, rear right | −83.64987, +37.416675 | 91.64 | 79.64 | −121.62° to −106.57° |
| pole 4, rear left | +83.64987, +37.416675 | 91.64 | 79.64 | +106.57° to +121.62° |

Using the viewer's Ø38.70 mm scan-ring envelope, the nominal free gap from the ring exterior to the closest pole surface is 88.96 mm at the front and 60.29 mm at the rear.

The bridge publishes diagnostics on `/scan_raw` and the filtered scan for SLAM and navigation on `/scan`. It intersects each beam with the modeled cylinders and emits NaN for masked measurements, keeping the rays unknown in SLAM Toolbox. Clearly closer returns are kept. The 3 mm radial and 12 mm range margins are initial commissioning values. The physical supports still occlude the space behind them.

With an LD19 device configured, supply the measured `XPLORER_LASER_TF` so the mask uses the sensor yaw relative to the robot forward direction. If the sensor is physically offset from the center of the CAD recess, supply `XPLORER_LASER_CAD_OFFSET` as measured forward,left in metres. This offset is independent of the TF translation from the robot reference point. Compare `/scan_raw` with `/scan` on a stationary robot, including an object placed in front of a support and one just outside its shadow, before commissioning navigation.

For the installed LD19 (yaw −1.53589 rad, zero CAD offset), stationary measurements on 2026-12-18 established four support shadows. The measured mask replaces the CAD mask on this mount. Including one degree of padding on each side, zero-based bins 16–34, 148–166, 220–234 and 309–322 are always unknown at all ranges. `/scan_raw` remains available for diagnostics. Recalibrate after moving the sensor or changing the tray. Other mounts use the CAD model above.

On this mount, isolated weak rear echoes (bins 108–110, 119 and 141–144, intensity 1–115, range 3–21 cm) require matching returns in both preceding revolutions within 1° and 1 cm. This applies only when both outside neighbors measure beyond 50 cm and the three frames span at most 400 ms. Unconfirmed samples are unknown. This can delay or miss a small, weakly reflecting moving object in these sectors; verify with physical targets before unattended operation.

Front bins 258–259 have a separate spike check. A lone weak hit (3–20 cm, intensity 1–105) after a clear frame is marked unknown only with clear surrounding rays (over 75 cm). A second hit passes unless the first was inside 10 cm and the second jumps away by over 3 cm. A third consecutive hit always passes. Test thin targets in this sector before unattended operation: the first detection may be delayed.

At bins 265–267, isolated weak returns (3–27 cm, intensity 1–115) between clear flanks over 75 cm require corroboration from a neighboring ray or two preceding revolutions. Hits inside 10.5 cm are inside the measured body envelope and cannot confirm these returns. Strong signals, broader contours and missing flank data bypass this filter. A thin, weak target can be delayed by two revolutions or missed if intermittent. Check with physical obstacles before unattended navigation.

At left support edges 15 and 323–325, a weak return up to 17 cm is suspect only when the outer flank measures beyond 75 cm and a recent return was inside 10 cm. Corroborating external returns on an adjacent ray or the preceding scan pass through. These edge bins remain outside the permanent mask. Check thin targets beside the supports before unattended operation.

### ESP32 and voice

Build the ESP32 with `pio run -d firmware/esp32`. The source uses the documented GPIO assignments. Encoder values are unsigned wrapping counters. IMU acceleration and yaw use MPU6050 reset ranges, and the power conversion assumes the installed R002 shunt. Verify orientation, sign and scale against independent measurements. The firmware limits duty and expires commands after 220 ms. Motor outputs are disabled in this build. Firmware upload is outside the simulator and CI tests.

For the voice worker, install `vosk` in a Pi virtual environment, point to a compatible Vosk model directory and set the input device from ALSA enumeration. A short acknowledgement plays during capture. The worker buffers audio at the wake boundary, checks trained words at the enrolled lengths and keeps Vosk loaded during reply playback. Browser voice tests wait for a real detection when the worker is ready.

### Companion voice

**Einstellungen → Sprachcheck** shows the microphone, configured models and selected speaker voice. The microphone test transcribes one local phrase without running commands. The other two tests play the wake tone or saved voice through the robot speaker. Playback success reports the audio process result; check audibility at the robot.

OpenRouter is optional. Under **Stimme und Persönlichkeit → OpenRouter**, save a provider key and enable short replies. A dashboard key takes precedence over `OPENROUTER_API_KEY`. It is stored in `openrouter-voice.key` (mode 0600) outside the database and excluded from dashboard exports. Only enter credentials over a trusted connection. Removing the saved key restores the environment fallback, if present.

Under **Einstellungen → Stimme und Persönlichkeit**, preview the synthesized voice in the browser, select the speaker voice, configure conversation and set spontaneous chirps (0 disables them). Quiet hours follow the Pi clock and apply to spontaneous chirps only. Keeping the microphone available while charging prevents automatic deep sleep; manual deep sleep and automatic deep sleep on battery still switch the USB microphone off.

Local speech on the Pi uses `piper-tts==1.9.2` in a separate Python environment. Install the [Kerstin low 16 kHz model](https://huggingface.co/rhasspy/piper-voices/tree/main/de/de_DE/kerstin/low) and its matching JSON sidecar as `kerstin.onnx` and `kerstin.onnx.json`. Set `XPLORER_PIPER_PYTHON` to that environment's Python and `XPLORER_PIPER_MODEL` to the absolute ONNX path in the private dashboard environment. Restart `xplorer-web`. The service warms common German responses and caches up to 32 clips in memory. Without Piper, the initial voice is chirps.

Optional providers: `OPENAI_API_KEY` enables Nova and Coral, `ELEVENLABS_API_KEY` plus `XPLORER_ELEVEN_VOICE` (voice ID) enables ElevenLabs Flash. These providers receive the selected speech text, including browser previews. A dashboard transcription key alone does not enable cloud synthesis. `OPENROUTER_API_KEY` makes optional short replies available; enable them separately and choose a model in the dashboard. Provider calls can incur charges.

Explicit local commands such as “Stopp”, “Wie geht es dir?”, “Nick mal” or “Schau nach links” bypass cloud transcription when recognized locally. A restricted German vocabulary can provide early replies to multiword phrases. Voice stop requires active capture and is unavailable during playback. Use the dashboard Stop control to interrupt playback and motion. The displayed route timing starts at the end of local transcription and excludes speech synthesis and playback.

When enabled, up to three further turns start without another wake word, each for up to eight seconds. Follow-ups permit conversation and stop; other actions require a fresh wake. Unclear speech prompts a clarification while turns remain. Follow-up audio stays local by default. With **OpenAI auch für Rückfragen verwenden** enabled and OpenAI transcription selected, recognized follow-ups outside the local command list send their audio to the configured OpenAI model without a fresh wake. Transcripts persist in the existing voice log. Short replies may send text, style, mood, robot name and up to five recent turns to the Pi chat provider or selected OpenRouter model. “Nenn mich …” stores a preferred name locally; deleting it in settings leaves past logs intact.

### Companion reactions

Under **Settings → Audio**, clear **Antworten vorlesen (Text-to-Speech)** and save to keep the current voice selection but use only local reaction sounds for replies. The browser voice preview remains explicit and can use a cloud provider. This switch leaves the microphone, transcription, chat and live audio settings unchanged.

Tap the Cockpit heart three times within twelve seconds, waiting for each response. Try “Fein gemacht”, “Kuscheln”, “Spiel mit mir” and “Kuckuck”. “Gute Nacht” suspends spontaneous reactions for eight hours or until a new direct voice command. In deep standby the microphone and the search are off.

Say the trained name once, pause for the cue, then speak. If another sound woke the robot, use **Fehlalarm melden** in Audio within two minutes. Only the most recent trained hit can be marked. The server keeps its spectral features briefly in RAM and saves them locally when marked. Up to eight counterexamples can also be recorded under **Eigenes Weckwort trainieren**. Recheck both the real name and the sound that caused the false alarm there. Clear counterexamples if an actual wake was marked by mistake.

For local presence checks, run `scripts/install-presence.sh` as the Pi service user with Python venv and curl installed, enable `XPLORER_CAMERA=1` and restart the dashboard. The script installs OpenCV and [YuNet](https://github.com/opencv/opencv_zoo/tree/main/models/face_detection_yunet) under `~/xplorer-runtime/presence`. Set **Nach Menschen schauen** in minutes (zero disables automatic checks). **Such mich** requests one check. The robot stays stationary and looks for a face in two fresh frames without storing the images or identifying anyone. Automatic checks respect quiet hours, pause while busy and require charging or at least 25% battery. A new greeting requires two intervening misses and a fifteen-minute cooldown.

## Installed Pi dashboard

The hardware dashboard runs at http://xplorer.local:8080 through the repository's `deploy/xplorer-web.service` unit and starts at boot. Its application lives at `/home/xplorer/xplorer-software` and uses Node 24.13.0 under `/home/xplorer/xplorer-runtime`. After updating the built dashboard and production dependencies, restart the service with `sudo systemctl restart xplorer-web`.

The Cockpit's speaker and microphone buttons control live audio independently. Listening works over the LAN HTTP address. To speak from a browser, open the dashboard through trusted HTTPS (a reverse proxy must preserve the `Host` header and forward WebSocket upgrades), or forward the dashboard to localhost via `ssh -N -L 8080:127.0.0.1:8080 xplorer@xplorer.local` and open `http://localhost:8080/` on that computer. Allow microphone access when prompted. The robot's wake-word listener pauses during live audio and resumes afterward.

On a Pi enrolled in a Tailscale network, `sudo tailscale serve --bg --https=443 http://127.0.0.1:8080` adds a tailnet-only HTTPS address without changing the existing LAN address. Use the HTTPS URL printed by Tailscale Serve for the browser microphone.

Anyone with access to the hardware dashboard can reboot or shut down the Pi from the power menu. Install the units and tmpfiles configuration under `deploy/xplorer-power*` and enable `xplorer-power@poweroff.path` and `xplorer-power@reboot.path`. The main switch disconnects the battery after software shutdown.

The map setup can also request a restart of the Docker container named `xplorer-ros`. With the same tmpfiles configuration installed, copy `deploy/xplorer-ros-restart.path` and `deploy/xplorer-ros-restart.service` into `/etc/systemd/system/`, run `sudo systemctl daemon-reload`, then `sudo systemctl enable --now xplorer-ros-restart.path`.

Sign in with `alf-e`. The browser remembers the sign-in across dashboard and Pi restarts. The private environment file controls camera, voice and provider configuration. For a fresh deployment with the same paths, prepare the application and its production dependencies under `/home/xplorer/xplorer-software` and install the ARM64 Node distribution at the path in the unit. Create `~/.config/xplorer/web.env` with mode 0600 and set `XPLORER_BACKEND=hardware`, `XPLORER_HOST=0.0.0.0`, `XPLORER_CAMERA=1` and `XPLORER_DATA=/home/xplorer/xplorer-software/data-hardware`. Then install and enable the unit.

```sh
sudo install -m 0644 deploy/xplorer-web.service /etc/systemd/system/xplorer-web.service
sudo systemctl daemon-reload
sudo systemctl enable --now xplorer-web
```

For voice, set `XPLORER_VOICE=1`, `XPLORER_VOICE_PYTHON=/home/xplorer/xplorer-runtime/voice/venv/bin/python` and `XPLORER_VOSK_MODEL=/home/xplorer/xplorer-runtime/voice/vosk-model-small-en-us-0.15` in the same file. Set model credentials and `XPLORER_CHAT=pi` for spoken prompts to chat.

To enable German, extract `vosk-model-small-de-0.15` from the [Vosk model list](https://alphacephei.com/vosk/models) and set `XPLORER_VOSK_MODEL_DE` to its absolute path. Restart the dashboard service. Select **Local speech model** under **Settings → Voice**. The selected model handles wake words, voice commands, **Define by voice**, and manual audio transcription locally. Each language keeps its own wake words. German starts with `hallo roboter`.

**Speech after wake word** defaults to **Local · Vosk**. To enable the optional OpenAI mode, set `XPLORER_TRANSCRIPTION_API_KEY` (or `OPENAI_API_KEY`) in the private dashboard environment file and restart the service. When selected, the dashboard sends the command recording after the wake tone to OpenAI's `gpt-transcribe` model. On a network error, API error, empty result, or six-second timeout, it uses the local transcript of the same recording. Wake-word detection, **Define by voice**, and manual audio transcription stay local.

On the XPlorer Raspberry Pi 4, Vosk remains the default after a local comparison using six five-second German clips. Two synthesized voices were played through a nearby laptop and recorded with the robot microphone. Every engine received the same 16 kHz mono recordings. Word errors count insertions, deletions, and substitutions while ignoring case and punctuation. Median times measure transcription of a complete clip. In normal use, Vosk processes audio during recording.

| Model | Word errors across 31 reference words | Median per clip |
|---|---:|---:|
| Vosk small German 0.15 | 23 | 2.1 s |
| Whisper Tiny Q5_1 | 30 | 5.4 s |
| Whisper Base Q5_1 | 24 | 10.4 s |
| Whisper Base Q5_1, short context and greedy decoding | 24 | 3.7 s |

Both Whisper models reported music on a recording without speech. Vosk returned an empty transcript. On three directly supplied source clips, all models made at most three word errors across 15 reference words. These results reflect a small sample with this microphone and playback setup. Whisper ran in a separate benchmark and is not installed as a dashboard transcription mode.

The Pi passed the Node and Python test suites on Raspberry Pi OS 64-bit. Authenticated MJPEG over the LAN delivered 61 frames in 6 seconds at 640 × 480, about 10 fps and 56 KiB/s. Run `python3 scripts/check-pi-media.py --seconds 10` on the Pi to repeat the MJPEG benchmark. The Pi SDK initialized an ARM64 session without submitting a model request. The USB lavalier recorded 64,000 bytes for a two-second mono 16 kHz sample. In this USB arrangement it is ALSA `plughw:CARD=Device,DEV=0`, and the Jieli playback device is `plughw:CARD=Device_1,DEV=0` at 30% PCM. ALSA accepted the acknowledgement tone on that output. Recheck names when the USB arrangement changes. The English Vosk model and virtual environment started on ARM64. Wake-word and transcription acceptance still needs an utterance at the microphone.

The full ARM64 `xplorer-ros` image built on the Pi. A device-free bench run started the bridge, EKF and SLAM Toolbox together using synthetic calibration and verified the private socket. Nav2 Bringup and AMCL were present. MJPEG delivered 102 frames in 10.1 seconds and 101 frames in 10 seconds on repeat. Individual ROS processes showed roughly 157–200 MiB RSS, including shared pages, and the Pi reported 53.5 °C at the end. The benchmark exercised startup and concurrent streaming with no incoming scans or navigation workload. The benchmark container was stopped afterward. The dashboard remains enabled.

## Remaining integration and acceptance

| Area | Present in this checkout | Required for physical acceptance |
| --- | --- | --- |
| Browser and manual controls | Authenticated API, WebSocket, hold-to-drive, exclusive lease, Stop, job state, simulator and host MJPEG | Disconnect behavior with measured wheel response |
| Map revisions and editing | Live SLAM grid capture, immutable occupancy grids and annotations, draft editor, activation, floor revisions and simulator planning | Validate capture with calibrated hardware, save pose graphs, integrate Nav2 and AMCL, build keep-out masks |
| Localization | Simulator floor hints and a standalone stationary scan scorer with ambiguity tests | Generate and score real floor/pose hypotheses at runtime, detect carrying, verify against AMCL and independently measure pose and endpoint errors |
| Hardware | ESP32 serial PWM/telemetry and watchdog, LD19 decoder and CAD mask, ROS topics and private power polling | Closed-loop wheel control, commissioned safety sensors, supervised control wiring and firmware watchdog measurement |
| Voice and charging | Local robot sounds, photos and recording tools, local voice worker, simulated docking and tested final-approach policy | Validate utterances on ARM64 and add physical marker alignment and charge confirmation |
| Companion behavior | Browser/Pi chat, robot tools, configurable response style, simulated idle greeting and low-battery docking | Commission physical battery thresholds, idle motion and permitted activity areas |

Record each hardware trial with software revision, configuration, floor and map revision. For designated targets record independent localization and endpoint errors separately, including misses, ambiguous attempts, maximum and fraction within 5 cm. The 5 cm requirement has no physical measurements yet. Use a separate record for angular error, recovery time and confirmed charging.

### Driving an entire floor for mapping

Open **Map → Neue Karte**, name the floor, and start capture. Once the live map and robot pose appear, hold WASD, an arrow key, or an on-screen direction to drive slowly through the rooms and hallways. Use the camera to see where you are driving and the SLAM grid to check coverage. Return to the starting area when possible so SLAM can close the loop, stop, and select **Aufnahme übernehmen**. This saves the current grid as a draft and opens the room editor. Unseen cells stay unknown.

The dashboard reads scans and maps through the private ROS socket. Raw-only LiDAR remains available for sensor commissioning. Automatic relocalization requires repeated, distinct matches in an active map and can leave the location unknown in symmetric or changed rooms.

Open **Settings → Voice** to control wake-word listening. Add one or more words or short phrases in **Settings → Voice**. The Pi checks them against its installed English model. Say any configured wake word, wait for the acknowledgement, then speak. Removing the last word pauses detection until another is added. The dashboard forwards the recognized text to Pi chat and persists the transcript, reply, and tool activity in **Logs**. The voice history follows the dashboard access policy, including token-free access when the dashboard is configured as open. It contains recognized text and does not store a microphone recording.

The overview battery tooltip estimates remaining runtime from the smoothed voltage-based charge estimate, configured full-pack capacity and recent discharge current. Set the full pack capacity in Ah under **Settings → Battery**. The installed 3S2P pack is rated at 6.0 Ah. Runtime is unavailable until the dashboard has a measurable discharge current and enough recent samples.
