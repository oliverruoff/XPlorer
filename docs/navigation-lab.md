# XPlorer Navigation Lab

Node 24+, `npm ci`. Ohne ROS, Roboter oder Modellzugang:

- `npm run sim`: lokale URL öffnen. Standard ist `backups/maps/Erdgeschoss_v1.json` (nur lesend, keine Aktivierung). Start- und Zielraum wählen, „Simulieren“ und „Abspielen“. Die rote Treppenzone bleibt gesperrt. Unbekannte Zellen liefern keine erfundenen LiDAR-Treffer und gelten beim Fahrtest als nicht befahrbar. Die 56 Raumkombinationen werden auf Planbarkeit geprüft, nicht alle automatisch abgefahren. Über das Menü oben rechts bleiben die synthetischen Szenarien erreichbar. Szenario auswählen, abspielen, Zeitregler ziehen, Kamera drehen oder folgen lassen. Die Simulation läuft vor der Wiedergabe mit virtueller Zeit.
- `npm run test:sim`: Szenarien und Agentenübergabe. `npm test`: gesamte Node-Testsuite.
- `npx playwright install chromium` und `npm run sim -- --screenshots`: Browseraufnahmen einschließlich der privaten Wohnungskarte unter `dist/replays/` (vor dem nächsten Build kopieren).

`software/sim/world.ts` speist den produktiven `driveRoute` mit 360 Strahlen, Radodometrie und virtueller Uhr. 10-ms-Integration, getrennte tatsächliche und geschätzte Position, Motorträgheit, Schlupf, Messrauschen und Strahlausfälle. Reproduzierbar über `simulate(szenario, seed, entscheidung)`. Der Replay zeigt die tatsächliche simulierte Pose und die Welt inklusive zunächst unbekannter Hindernisse; der Planer erhält nur Basiskarte und simulierte Messungen. Der Kollisionscheck nutzt einen konservativen Chassis-Kreis. Parameter sind Näherungen, nicht am Gerät kalibriert. Kein 3D-Physikmodell, keine Kamerasimulation, kein ROS-Timing und keine echte Modellentscheidung. Der Testagent antwortet nach 4,5 virtuellen Sekunden. Separater Loopback-Test mit echter Terminal-Extension und nachgebildeter HTTP-Gegenstelle.

## Optionale Pi-Hilfe

Nur für überwachte Tests nach Hardwareprüfung: `XPLORER_PI_TERMINAL=1` und `XPLORER_AGENT_RECOVERY=1`. Standardmäßig keine automatische Agentenübergabe. Pi-Terminal im Dashboard offen halten. Zugriff nur vertrauenswürdigen Clients geben. Ein verbundenes Modell kann bei Bedarf `take_photo` und `analyze_photo` nutzen (Bildunterstützung nötig). Das kann Kameradaten an den Modellanbieter übertragen.

Bei einer Störung stoppt der Antrieb. Die Sitzung erhält Fehler, Position, Ziel und Kartenrevision. `navigation_recovery` akzeptiert genau eine Antwort: `stop`, `retry`, `left` oder `right` (seitlicher Zwischenpunkt 32 cm im Roboterkoordinatensystem, keine direkte Motorsteuerung). Ohne Sitzung, bei Abbruch, Trennung oder nach 45 Sekunden keine Wiederaufnahme. Nur ausgewählte Blockaden erlauben einen Versuch nach zwei Positionsprüfungen und neuer Wegplanung. Eine weitere Störung beendet den Versuch. Sensorfehler bleiben gesperrt. Kein Ersatz für Not-Aus oder Aufsicht.
