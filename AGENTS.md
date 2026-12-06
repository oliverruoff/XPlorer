# XPlorer

## Fahrantrieb gesperrt

Der rechte Motortreiber am physischen XPlorer ist defekt. Vor jeder Implementierung, Aktivierung oder Erprobung von Motorbewegungen am Roboter muss der User ausdrücklich bestätigen, dass er den defekten rechten Motortreiber ausgetauscht hat. Bis dahin bleiben die Motor-PWM in der ESP32-Firmware deaktiviert und der Dashboard-Hardwaremodus ohne Fahrfreigabe. Die Bestätigung ist Voraussetzung für die anschließende Inbetriebnahme und Prüfung des Antriebs.

## Raspberry Pi

- Raspberry Pi 4 Model B mit 4 GB RAM. Raspberry Pi OS Lite (64 Bit, Debian 13) startet vom SanDisk Cruzer Fit (64 GB).
- Der Pi verbindet sich mit dem WLAN `hyrule`. Der Hostname ist `xplorer.local`. Beim Test hatte der Pi die DHCP-Adresse `192.168.1.203`. Wenn der Hostname nicht aufgelöst wird, die aktuelle Adresse im Router nachsehen.
- SSH mit Passwortanmeldung als `xplorer`. Der Benutzer kann mit `sudo` Befehle als root ausführen. Zugangsdaten außerhalb des Repositorys beziehen.

```sh
ssh xplorer@xplorer.local
sudo -n id -u
```

Der zweite Befehl gibt bei funktionierendem sudo-Zugriff `0` aus. Die folgenden Hardwarebefehle laufen auf dem Pi.

## Dashboard auf dem Roboter bereitstellen

Nach Änderungen am Dashboard oder an dessen Backend die neue Version auf dem Raspberry Pi bereitstellen. Anschließend unter [http://xplorer.local:8080/](http://xplorer.local:8080/) prüfen, dass das Dashboard erreichbar ist und die geänderte Funktion dort verfügbar ist.

## USB-Lautsprecher

Der Lautsprecher hängt am USB-Hub. Bei der zuletzt geprüften USB-Belegung erkennt ALSA ihn als `USB Composite Device` (Jieli Technology) mit Karten-ID `Device_1` und Playback-Gerät `0`. Bei geänderter USB-Belegung mit `aplay -l` prüfen.

```sh
aplay -l
aplay -D plughw:CARD=Device_1,DEV=0 test.wav
amixer -c Device_1 sget PCM
```

Die Wiedergabe über dieses Gerät wurde vor Ort bestätigt. Der Regler `PCM` stand im Normalbetrieb auf 30 % (ALSA-Rohwert 44 auf beiden Kanälen). Für einen kurzen Lautstärketest wurde er auf 100 % gesetzt und danach auf den vorherigen Wert zurückgestellt.

## Kamera

Die Kamera lässt sich mit `rpicam-still` headless ansprechen. Sie ist kopfüber montiert. Zusammen drehen `--hflip` und `--vflip` das Bild um 180°.

```sh
rpicam-still --nopreview --timeout 1500 --width 1280 --height 960 --hflip --vflip --output /tmp/xplorer-camera.jpg
```

Das Bild anschließend vom Rechner aus herunterladen.

```sh
scp xplorer@xplorer.local:/tmp/xplorer-camera.jpg .
```
