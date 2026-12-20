# XPlorer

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

Der Lautsprecher hängt am USB-Hub. ALSA erkennt ihn als `USB Composite Device` (Jieli Technology) mit Playback-Gerät `0`. Die installierte Regel `deploy/99-xplorer-audio.rules` vergibt die feste Karten-ID `XPlorerSpeaker` und benennt das USB-Mikrofon `XPlorerMic`. Bei geänderter USB-Belegung mit `aplay -l` und `arecord -l` prüfen.

```sh
aplay -l
aplay -D plughw:CARD=XPlorerSpeaker,DEV=0 test.wav
amixer -c XPlorerSpeaker sget PCM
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
