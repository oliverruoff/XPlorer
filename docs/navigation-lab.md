# XPlorer Navigation Lab

## Standardnavigation auf dem Roboter

**Alle Karten- und Raumziele nutzen automatisch die neue Navigation**, unabhängig davon, ob sie über das Dashboard, Sprache oder eine Routine angefordert werden. Kein zusätzlicher Schalter. Die manuelle Steuerung ist unverändert. Bis zur Hardwarevalidierung nur unter Aufsicht betreiben. Zuerst Dashboard und Server aus demselben Stand bauen und installieren (`npm ci`, `npm run build`). Auch das ROS-Image neu bauen (`docker build -t xplorer-ros software/ros`) und den Container mit der bisherigen Geräte-, Socket- und Kalibrierungskonfiguration aus diesem Image neu erstellen. Ein Neustart des alten Containers genügt nicht. Siehe `docs/setup/software.md`. Kein Firmware-Update erforderlich für diesen Softwarewechsel.

Vor Ort freie, ebene Fläche fern von Treppen, Menschen und Tieren wählen. Stoppmöglichkeit vorab überprüfen. In der Übersicht lokalisieren, auf der Karte ein nahes freies Ziel wählen und wie gewohnt „Losfahren“ drücken. Zuerst eine kurze Gerade, dann eine flache Kurve testen. Bei unerwartetem Verhalten sofort stoppen.

Die Standardnavigation kombiniert FLOW, CURVES, ROLLING und RAMP; diese Kombination ist nicht auf dem Gerät validiert. Hardware-Kurven nur aus der Vorwärtsbewegung, mit separatem `/curve-drive`-Befehl an die neue Bridge und Encoderregelung. Keine Weiterleitung als manuelle PWM bei fehlender Unterstützung. Alte Bridge, fehlende Kalibrierung oder fehlende Motor-Telemetrie sperren die Navigation. Das Motor- und Lastmodell bleibt ausschließlich im Simulator. Die folgenden Einzelmessungen gelten nicht für das kombinierte Hardwareprofil.

Node 24+, `npm ci`. Ohne ROS, Roboter oder Modellzugang:

- `npm run sim`: lokale URL öffnen. Standard ist `backups/maps/Erdgeschoss_v1.json` (nur lesend, keine Aktivierung). Start- und Zielraum wählen, „Simulieren“ und „Abspielen“. Die rote Treppenzone bleibt gesperrt. Unbekannte Zellen liefern keine erfundenen LiDAR-Treffer und gelten beim Fahrtest als nicht befahrbar. Die 56 Raumkombinationen werden auf Planbarkeit geprüft, nicht alle automatisch abgefahren. Über das Menü oben rechts bleiben die synthetischen Szenarien erreichbar. Szenario auswählen, abspielen, Zeitregler ziehen, Kamera drehen oder folgen lassen. Die Simulation läuft vor der Wiedergabe mit virtueller Zeit.
- `npm run test:sim`: Szenarien und Agentenübergabe. `npm test`: gesamte Node-Testsuite.
- `npx playwright install chromium` und `npm run sim -- --screenshots`: Browseraufnahmen einschließlich der privaten Wohnungskarte unter `dist/replays/` (vor dem nächsten Build kopieren).

`software/sim/world.ts` speist den produktiven `driveRoute` mit 360 Strahlen, Radodometrie und virtueller Uhr. 10-ms-Integration, getrennte tatsächliche und geschätzte Position, Motorträgheit, Schlupf, Messrauschen und Strahlausfälle. Reproduzierbar über `simulate(szenario, seed, entscheidung)`. Der Replay zeigt die tatsächliche simulierte Pose und die Welt inklusive zunächst unbekannter Hindernisse; der Planer erhält nur Basiskarte und simulierte Messungen. Der Kollisionscheck nutzt einen konservativen Chassis-Kreis. Parameter sind Näherungen, nicht am Gerät kalibriert. Kein 3D-Physikmodell, keine Kamerasimulation, kein ROS-Timing und keine echte Modellentscheidung. Der Testagent antwortet nach 4,5 virtuellen Sekunden. Separater Loopback-Test mit echter Terminal-Extension und nachgebildeter HTTP-Gegenstelle.

## Fahrvergleich auf der gespeicherten Karte

Der Benchmark fährt alle gerichteten Raumpaare mit dem produktiven Regler ab. Das Labor bietet Raumziele mit abschließender Drehung oder reproduzierbare Kartenpunkte ohne vorgegebene Blickrichtung an. `clickTarget` wählt vor dem Start einen anderen, statisch planbaren Punkt im Zielraum; mehrere Versuche können denselben Punkt treffen. Es sind keine beliebigen Klicks auf Wände oder gesperrte Zellen.

- `ideal`: unmittelbare Messwerte und Befehle, weiterhin mit Motorträgheit und Rauschen. Nur dieses Profil direkt mit dem alten Stand vergleichen.
- `bridge` (Standard im Raum-Replay): Messwerte alle 100 ms, Motorbefehle im 35-ms-Takt auf dem 10-ms-Simulationsraster. Die letzten 250 ms nach dem Stoppbefehl zählen mit. `slow`: Messwerte alle 200 ms.
- `rough`: wie `bridge`, aber mit 5 % fehlenden Einzelstrahlen statt 0,3 %, bis 16 statt 6 mm zusätzlicher Reichweite und asymmetrischem Schlupf. Kein Modell kompletter Sensorausfälle. Diese werden im Szenario `blind` getestet.

Beispiel für einen vollständigen Vergleich ab Repository-Wurzel, mit eigenen Ausgabeverzeichnissen pro Lauf. Der alte Stand braucht nur das aktuelle Messskript; beim Vergleich keine neuen Profile im alten Simulator verwenden. Die Ausgaben enthalten private Kartendaten und gehören nicht ins Git. Ein Build leert `dist/`.

```sh
export WORKERS=5
OUT=$(mktemp -d)
mkdir -p "$OUT/base/scripts"
git archive eb9a932 | tar -x -C "$OUT/base"
ln -s "$PWD/node_modules" "$OUT/base/node_modules"
cp scripts/benchmark.mjs "$OUT/base/scripts/"
node "$OUT/base/scripts/benchmark.mjs" "$OUT/before" 42
node scripts/benchmark.mjs "$OUT/rooms" 42,7,91
TIMING=bridge node scripts/benchmark.mjs "$OUT/bridge" 42,7,91
TIMING=bridge CLICKS=1 node scripts/benchmark.mjs "$OUT/points" 42,7,91
TIMING=rough node scripts/benchmark.mjs "$OUT/stress" 137,2026
node scripts/navigation-report.mjs "$OUT"
echo "$OUT/report"
```

Optional nach den Seeds z. B. `01,10` für Büro → Flur und zurück. Die Ergebnisdatei enthält pro Fahrt den Stoppbefehl, Zeit, Ziel- und Winkelfehler, Kollision, Neuplanungen und Anfragen. `gapCm: null` bedeutet, dass im begrenzten Prüfumfeld kein Hindernis gemessen wurde. Rohdaten je Fahrt: Zeit in ms, tatsächliche x/y/Richtung, geschätzte x/y/Richtung, linke und rechte Motoranforderung. Der Bericht erzeugt PNGs, CSV und JSON aus diesen Daten. Erfolg erfordert keinen Fehler, keine Kollision, beide Motoranforderungen null, unter 10 cm Restabstand und bei Raumzielen unter 12° Richtungsfehler. Alle Zeiten sind virtuelle Fahrzeiten, keine Rechenzeitmessung. Der Testagent antwortet mit `retry`; das ersetzt weder eine reale Agentenentscheidung noch den Nachweis, dass jede Fahrt ohne Hilfe funktioniert.

### Messstand mit den obigen Seeds

Seed 42, direkt: 16/56 → 56/56 erreicht, 7 → 0 Kollisionen, 41 → 0 Agentenanfragen. Auf den 16 beiderseits erfolgreichen Strecken sank die Gesamtfahrzeit von 482,35 auf 352,75 s (−26,9 %). Alle 16 waren schneller. Abgebrochene Fahrten zählen nicht zum Zeitvergleich.

| Profil | Erreicht | Agentenanfragen | Kollisionen |
| --- | ---: | ---: | ---: |
| Raumziele, direkt (inkl. Seed 42) | 168/168 | 1 | 0 |
| Raumziele, Bridge | 168/168 | 0 | 0 |
| Kartenpunkte, Bridge | 168/168 | 1 | 0 |
| Stresstest | 110/112 | 17 | 0 |

597 von 616 Fahrten schafften es ohne Rückfrage, 17 nach simuliertem Retry. Zwei Stopps bei Stress-Seed 2026: Küche → Büro (zu eng) und Küche → Abstellkammer (Position nicht bestätigt). Kleinster gemessener Abstand im Modell: 1,21 cm. Das ist keine garantierte Sicherheitsreserve am Gerät. Gleiche Karte und teils gleiche Seeds wie bei der Entwicklung, kein unabhängiger Nachweis für andere Wohnungen.

## Experiment: Fahrfluss (nur virtuelle Uhr, standardmäßig aus)

`XPLORER_SIM_FLOW=1` beginnt nach 100 statt 200 ms mit der Stillstandsprüfung und wechselt erst bei 36/23 statt 45/30 cm aus dem schnellen/normalen Profil. Die zwei unabhängigen Messungen bleiben erforderlich. Kein Kurvenregler: Die reale Bridge regelt ungleiche Radbefehle nicht wie Geradeausprofile nach (`software/ros/drive_balance.py`).

```sh
OUT=$(mktemp -d)
TIMING=bridge XPLORER_SIM_FLOW=0 node scripts/benchmark.mjs "$OUT/base" 42
TIMING=bridge XPLORER_SIM_FLOW=1 node scripts/benchmark.mjs "$OUT/flow" 42
node scripts/compare-flow.mjs "$OUT/base" "$OUT/flow"
```

Für Stress beide Male `TIMING=rough` und Seed `2026` verwenden. Nur identische Zielarten vergleichen. Zeiten, Stoppbefehle und Befehlswechsel zählen nur auf beiderseits erfolgreichen Fahrten. Befehlswechsel sind kein gemessener mechanischer Ruck. Bei neu fehlgeschlagenen Fahrten, Kollision oder fehlendem Endstopp meldet der Vergleich einen Fehler.

Bridge, Seed 42: beide 56/56 ohne Kollision. 1757,4 → 1681,1 s, aber 464 → 465 Stoppbefehle, 3919 → 4112 Befehlswechsel und 3,10 → 2,61 cm kleinster Modellabstand. Keine Freigabe für echte Fahrten.

## Kurvenversuch (virtuelle Uhr, separat von SIM_FLOW)

Im obigen Vergleich `XPLORER_SIM_FLOW` durch `XPLORER_SIM_CURVES` ersetzen, die jeweils andere Option deaktiviert lassen. Der Regler schätzt die Krümmung aus Lenkwinkel und Vorschau (max. 55 cm), mit 187 mm Spurweite. Unterschiedliche Ein- und Austrittswinkel und Stufen von 18 Einheiten am inneren Rad reduzieren Befehlswechsel. Nur in freier Umgebung (36 cm Radius um LiDAR in Karte und Scan), ohne geschützte Route oder markierten Teppich auf der Karte. `pivots` zählt zusammenhängende Gegenlaufphasen, `arcs` ungleich schnelle Vorwärtsphasen. Keine physische Ruckmessung.

Vergleich zu main 5a0c5dd, ohne SIM_FLOW:

| Profil | Erreicht | Zeit (s) | Drehphasen | Befehlswechsel | Min. Abstand (cm) |
| --- | --- | --- | --- | --- | --- |
| Bridge 42 | 56 → 56 | 1757,4 → 1684,4 | 869 → 692 | 3919 → 3541 | 3,10 → 2,83 |
| Rough 2026 | 46 → 50 | 1571,8 → 1453,2 | 803 → 600 | 3493 → 2973 | 2,20 → 2,37 |

Keine Kollisionen und keine neu fehlgeschlagenen Fahrten in diesen beiden Läufen. Sechs Stressfahrten vom gleichen Start bleiben erfolglos. Zeit und Bewegungszahlen jeweils nur für gemeinsame Erfolge. Nicht unabhängig validiert.

`software/ros/curve_lab.py` regelt in der Hardware-Navigation unterschiedliche Encoder-Sollwerte mit interpolierter Vorsteuerung. Die Fahrsimulation verwendet diese Regelung nicht. Die Simulation nimmt ideale Proportionalität der Radgeschwindigkeiten zu den Befehlen an. Die normale manuelle Schnittstelle behandelt ungleiche Werte als rohe PWM und ist nicht für diese Kurvenbefehle geeignet. Tests: `python3 -B -m unittest discover -s tests -p test_curve_lab.py` und `node --test tests/curve-lab.test.ts`.

## Positionskorrektur während der Fahrt (nur Simulation)

Für beide Läufe `XPLORER_SIM_CURVES=1 XPLORER_SIM_FLOW=0` setzen und `XPLORER_SIM_ROLLING=0` mit `XPLORER_SIM_ROLLING=1` vergleichen. Ab 76 cm Wegstrecke werden auf freien Geraden zwei verschiedene Scan-/Encoderpaare verglichen. Maximal 20 ms Zeitversatz pro Paar, höchstens 150 ms zwischen Paaren. Match-Score ab 0,72, Korrektur maximal 25 mm und 0,025 rad, Differenz der Korrekturen maximal 15 mm und 0,015 rad. Bei Übereinstimmung wird am 80-cm-Kontrollpunkt die mittlere Korrektur auf die aktuelle Radpose angewendet. Der nächste Kontrollpunkt verlangt wieder Stillstand. Keine rollende Korrektur bei Bodenaufnahmen, markierten Teppichen oder weniger als 2,05 m freier Reststrecke bis zum Wegpunkt. Der frühere Versuch mit 45 cm verfehlte im Stresslauf Esszimmer → Speisekammer die Zieltoleranz (10,63 cm).

| Profil | Erreicht | Zeit (s) | Stoppbefehle | Kleinster Modellabstand (cm) |
| --- | --- | --- | --- | --- |
| Bridge 42 | 56 → 56 | 1684,4 → 1674,4 | 462 → 433 | 2,83 → 2,83 |
| Rough 2026 | 50 → 50 | 1635,5 → 1627,6 | 435 → 435 | 2,37 → 2,37 |
| Bridge 313 (Teilmenge) | 16 → 16 | 415,7 → 414,7 | 118 → 110 | 4,00 → 4,00 |

Teilmenge: `01,12,23,34,45,56,67,70,10,21,32,43,54,65,76,07`. Keine neuen Fehlschläge oder Kollisionen. Minima gelten pro Profil, nicht pro Strecke. Kein Hardwarebetrieb: Die virtuelle Uhr modelliert weder Rechenzeit des Scan-Matchings noch die Verzerrung eines während der Fahrt aufgenommenen Laserscans. Tests: `node --test tests/rolling-fix.test.ts`.

## Anfahren und Bremsen unter Last (nur virtuelle Uhr)

`XPLORER_SIM_MOTOR=floor` verwendet die drei Geradeausprofile aus `software/ros/drive_balance.py` (1260/2040/2340 Ticks/s unter Last) und die provisorische Kalibrierung aus `docs/setup/software.md` (0,0864/0,0840 mm pro Tick, Spurweite 180 mm). Daraus folgen Sollwerte 10,7/17,4/19,9 cm/s, keine gemessenen Bodengeschwindigkeiten. Drehungen nutzen weiter die alte Verstärkung. Das Modell lehnt `XPLORER_SIM_CURVES=1` ab: Die Bridge behandelt ungleiche Befehle als direkte PWM, für die keine belastbare Kennlinie vorliegt.

Annahmen, keine Hardwaremessungen: 65 ms Zeitkonstante unter Strom, 40 ms Auslauf. `resistance` blockiert die langsame Stufe unter 2,5 cm/s; `lip` legt nur im Szenario `free` einen 25 mm breiten Streifen bei x = Start + 2,53 m, nahe einem Wiederanfahren. Durchfahrt bei mindestens 15,5 cm/s oder höchster Stufe. Modelliert weder den Ton noch tatsächlichen Motorstrom, Radschlupf an einer Kante, Einzelradblockaden oder den vollständigen PI-Regler. `heldSeconds` zählt ausschließlich durch diese Lastannahmen blockierte Zeit mit Fahrbefehl. `accelCost` ist das Zeitintegral der quadrierten Längsbeschleunigung der simulierten Räder, `peak` deren maximaler Betrag in m/s². Keine IMU-Messung, keine Ruckmessung.

`XPLORER_SIM_RAMP=1` nutzt nur bestehende Geschwindigkeitsstufen. Offener Neustart ab über 60 cm Restweg statt 1 m mit der bisherigen hohen Stufe, bei fehlendem Anrollen unter 3 mm nach 200 ms frischen Raddaten früherer Wechsel auf die mittlere Stufe, nur nach Freiraumprüfung. Keine Änderung der Maximalleistung. Erst während der Fahrt Zwischenschritt beim Hochschalten und Abbremsen vor Pflichtstopps. Kein Verzögern von Stoppbefehlen.

```sh
OUT=$(mktemp -d)
export TIMING=bridge XPLORER_SIM_CURVES=0 XPLORER_SIM_FLOW=0 XPLORER_SIM_ROLLING=0
for p in 0 1; do
  export XPLORER_SIM_RAMP=$p
  XPLORER_SIM_MOTOR=floor node scripts/benchmark.mjs "$OUT/f$p" 42
  XPLORER_SIM_MOTOR=resistance node scripts/benchmark.mjs "$OUT/r$p" 313 01,12,23,34,45,56,67,70,10,21,32,43,54,65,76,07
done
node scripts/compare-flow.mjs "$OUT/f0" "$OUT/f1"
node scripts/compare-flow.mjs "$OUT/r0" "$OUT/r1"
node --test tests/motor-model.test.ts
```

Vergleich ohne → mit Rampe: `floor` 56/56 in beiden Läufen, 2664,7 → 2648,5 s, `peak` 4,41 → 3,85, kleinster Abstand 2,54 → 2,43 cm. `resistance` 16/16 in beiden Läufen, 645,6 → 639,5 s, blockiert 38,69 → 30,31 s insgesamt (auf vier Strecken länger), Stoppbefehle 119 → 123. Keine Kollision. Entwicklungsdaten, kein unabhängiger Nachweis für die Hardware.

Für einen Hardwareabgleich zuerst vorhandene Fahrten mit Zeitstempeln von Fahrbefehl, tatsächlicher `motorDuty`, linken/rechten Encoderständen, Akkuspannung und unabhängiger Wegmessung vergleichen. Anlaufverzögerung, Auslauf und Losbrechschwelle für beide Räder und Bodenarten getrennt schätzen. Keine Übernahme der angenommenen Lastgrenzen in die Hardwaresteuerung.

## Teppichversuche

Im Szenariomenü stehen schräge Anfahrt, Wenden, Umweg, eine unüberwindbare Kante und ein **synthetischer** Teppich auf der Strecke Wohnzimmer → Esszimmer zur Wahl. „Ohne Teppichmarkierung vergleichen“ lässt die Physik unverändert und entfernt nur die Information für den Planer. Die violette Fläche bleibt zur Kontrolle sichtbar. `node --test tests/carpet.test.ts` prüft unter anderem fünf Rausch-Seeds. Eine Blockade zählt einen Übergang in Stillstand, nicht zwingend einen fehlgeschlagenen Fahrversuch.

Die Testparameter sind Annahmen, keine gemessenen Grenzwerte: Radkontakte im Abstand von 187 mm, Kante ab 0,29 rad Schräglage oder unter 135 Duty blockiert, Losbrechschwelle beim Drehen 166, reduzierte Geschwindigkeiten auf dem Belag. Keine Erkennung von Teppichen durch LiDAR, keine Simulation von Falten, Fransen, Strom, Wärme oder tatsächlichen Florhöhen. Ein erfolgreicher Versuch ist keine Hardwarefreigabe.

Im Karteneditor unter „No-Go-Zonen & Teppiche“ den tatsächlichen Umriss als Teppich zeichnen. Nicht befahrbare Kanten und Treppen immer als No-Go-Zonen belassen. Wenn möglich plant die Navigation einen freien Umweg (bis 45 % länger), sonst bei ausreichend Platz Zwischenpunkte für eine gerade Auffahrt. Eine blockierte kleine Drehkorrektur auf einer markierten Fläche darf nach 500 ms für bis zu 150 ms die vorhandene höhere Leistungsstufe anfordern, nur nach Prüfung des Drehbereichs. Die maximale Leistung wird nicht erhöht. Die gesicherte Karte bleibt unverändert.

## Experimentell: schwierige Bodenstellen lernen

Standardmäßig aus. Nur für überwachte Fahrten. Auf Raspberry Pi OS `sudo apt install python3-opencv python3-numpy` und `npm ci` im Projekt ausführen. Kein Ollama. Ein lokaler Python-Prozess (nice +15, ein OpenCV-Thread, maximal 2 s) verarbeitet das JPEG im Speicher. Er prüft Textur und Kanten im auf 160 × 120 verkleinerten Bodenausschnitt. Muster, Rauschen und unscharfe Bilder können täuschen. Nach dem Wechsel alte Hinweise zurücksetzen.

1. Bei montierter Kamera im aufrechten Bild den Bodenpunkt auf halber Bildbreite und 80 % Bildhöhe von oben bestimmen. Den horizontalen Abstand **vom LiDAR-Zentrum** nach vorn in Metern messen. Ist dort kein Boden sichtbar oder liegt der Punkt außerhalb 0,20–0,60 m, nicht aktivieren. Nach Kameraverstellung neu messen und Hinweise löschen.
2. Für den Dashboard-Dienst `XPLORER_CAMERA=1`, `XPLORER_FLOOR_LEARNING=1`, und `XPLORER_FLOOR_RANGE_M` (Messwert mit Dezimalpunkt) setzen. Nach Neustart `GET /api/floor-learning` prüfen. `enabled` beschreibt die Konfiguration, nicht die Verfügbarkeit von OpenCV. `POST /api/floor-learning/reset` löscht im Stand die Hinweise der gewählten Revision. Zum Deaktivieren Lernschalter entfernen und Dienst neu starten.
3. Dieselbe längere Gerade mehrfach beaufsichtigt befahren. Während bestehender Lokalisierungsstopps mindestens 80 cm vor dem Wegpunkt startet maximal alle zwei Sekunden eine Aufnahme, nie mehrere gleichzeitig. Bei hoher Last (1-min-Last ≥ 80 % der CPU-Anzahl), ≤ 256 MiB freiem RAM oder kürzlich bestätigter Stelle (24 h) entfällt sie. Die Navigation wartet nicht; kommt das Bild zu spät, entfällt die Messung. Bei langsamem Kamerastart ggf. Livebild öffnen. Fehlende Bilder, unklare Antworten und Ausfälle ergeben keinen neuen Hinweis. Sehr kurze Strecken, Kurven und Stellen, an denen der Roboter gar nicht vorankommt, werden dadurch nicht zuverlässig erfasst.

Bei der nächsten bestätigten Position vergleicht der Regler die Radstrecke mit dem LiDAR-korrigierten Fortschritt. Nach Drehung oder Rückwärtsfahrt wird das Bild verworfen. Zwei Teppichmeldungen auf getrennten Fahrten innerhalb von 18 cm und mindestens einmal 4–12 cm Minderfortschritt ergeben eine bevorzugt zu umfahrende Stelle. Ohne Schlupf sind vier übereinstimmende Texturmessungen auf getrennten Fahrten nötig (Dichteunterschied jeweils ≤ 0,12). Überlappende Quadrate werden ohne Auffüllen von Löchern vereinigt. Das ist ein Indiz, kein Materialnachweis: auch Lokalisierungsfehler können Schlupf vortäuschen. Eine Hartbodenmeldung bei einer späteren Durchfahrt entfernt den Hinweis. Maximal 64 Einträge je Kartenrevision, nach 30 Tagen nicht mehr verwendet. Keine Änderungen der Originalkarte oder manueller Markierungen.

Die nächsten Hardwarefahrten dürfen kurze Umwege um solche 24 × 24 cm großen Schätzflächen wählen. Ohne freien Umweg bleibt die normale Route bestehen. Keine automatische Leistungssteigerung, keine erfundenen Teppichkanten, keine Freigabe gesperrter Bereiche. In der Übersicht und im Kartenbereich erscheinen bestätigte Stellen als goldene Schätzflächen in 2D und 3D. Violett bleibt manuell eingezeichneten Teppichen vorbehalten. Die Anzeige aktualisiert sich etwa alle fünf Sekunden über `GET /api/floor-learning/:id`. Sie zeigt dieselben Flächen wie die Umwegplanung, keine vermuteten Außenkanten. Die separate Ebene gehört zur jeweiligen Kartenversion und wird nicht in eine neue Version oder den Kartenexport übernommen. Hinweise sind keine No-Go-Zonen. Tests mit simulierten Fahrten und nachgebildeten Texturwerten: `node --test tests/floor-learning.test.ts`. Die tatsächliche Bilderkennung und Kamerakalibrierung benötigen einen separaten Praxistest.

## Optionale Pi-Hilfe

Nur für überwachte Tests nach Hardwareprüfung: `XPLORER_PI_TERMINAL=1` und `XPLORER_AGENT_RECOVERY=1`. Standardmäßig keine automatische Agentenübergabe. Pi-Terminal im Dashboard offen halten. Zugriff nur vertrauenswürdigen Clients geben. Ein verbundenes Modell kann bei Bedarf `take_photo` und `analyze_photo` nutzen (Bildunterstützung nötig). Das kann Kameradaten an den Modellanbieter übertragen.

Bei einer Störung stoppt der Antrieb. Die Sitzung erhält Fehler, Position, Ziel und Kartenrevision. `navigation_recovery` akzeptiert genau eine Antwort: `stop`, `retry`, `left` oder `right` (seitlicher Zwischenpunkt 32 cm im Roboterkoordinatensystem, keine direkte Motorsteuerung). Ohne Sitzung, bei Abbruch, Trennung oder nach 45 Sekunden keine Wiederaufnahme. Nur ausgewählte Blockaden erlauben einen Versuch nach zwei Positionsprüfungen und neuer Wegplanung. Eine weitere Störung beendet den Versuch. Sensorfehler bleiben gesperrt. Kein Ersatz für Not-Aus oder Aufsicht.
