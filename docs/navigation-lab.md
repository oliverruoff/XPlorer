# XPlorer Navigation Lab

Node 24+, `npm ci`. Ohne ROS, Roboter oder Modellzugang:

- `npm run sim`: lokale URL öffnen. Standard ist `backups/maps/Erdgeschoss_v1.json` (nur lesend, keine Aktivierung). Start- und Zielraum wählen, „Simulieren“ und „Abspielen“. Die rote Treppenzone bleibt gesperrt. Unbekannte Zellen liefern keine erfundenen LiDAR-Treffer und gelten beim Fahrtest als nicht befahrbar. Die 56 Raumkombinationen werden auf Planbarkeit geprüft, nicht alle automatisch abgefahren. Über das Menü oben rechts bleiben die synthetischen Szenarien erreichbar. Szenario auswählen, abspielen, Zeitregler ziehen, Kamera drehen oder folgen lassen. Die Simulation läuft vor der Wiedergabe mit virtueller Zeit.
- `npm run test:sim`: Szenarien und Agentenübergabe. `npm test`: gesamte Node-Testsuite.
- `npx playwright install chromium` und `npm run sim -- --screenshots`: Browseraufnahmen einschließlich der privaten Wohnungskarte unter `dist/replays/` (vor dem nächsten Build kopieren).

`software/sim/world.ts` speist den produktiven `driveRoute` mit 360 Strahlen, Radodometrie und virtueller Uhr. 10-ms-Integration, getrennte tatsächliche und geschätzte Position, Motorträgheit, Schlupf, Messrauschen und Strahlausfälle. Reproduzierbar über `simulate(szenario, seed, entscheidung)`. Der Replay zeigt die tatsächliche simulierte Pose und die Welt inklusive zunächst unbekannter Hindernisse; der Planer erhält nur Basiskarte und simulierte Messungen. Der Kollisionscheck nutzt einen konservativen Chassis-Kreis. Parameter sind Näherungen, nicht am Gerät kalibriert. Kein 3D-Physikmodell, keine Kamerasimulation, kein ROS-Timing und keine echte Modellentscheidung. Der Testagent antwortet nach 4,5 virtuellen Sekunden. Separater Loopback-Test mit echter Terminal-Extension und nachgebildeter HTTP-Gegenstelle.

## Adaptive Navigation (experimentell, standardmäßig aus)

`XPLORER_ADAPTIVE_NAV=1` beim Benchmark oder Dashboard-Dienst. Weglassen und Dienst neu starten für den bisherigen Regler. Nur beaufsichtigt mit aktueller Bridge, kalibrierten Encodern und erreichbarem Not-Aus testen. Kein automatischer Rollout. Erst auf freier ebener Fläche beide Kurvenrichtungen testen, dann Engstellen und markierte Teppiche. Die PWM-Werte stammen aus Geradeausprofilen, nicht aus belasteten Kurvenversuchen. Sie garantieren kein Drehmoment.

- Nach mindestens 250 ms Vorwärtsfahrt sind kleine Lenkkorrekturen bei freier Strecke erlaubt. Links/rechts als rohe PWM: 163/133 für links, 176/113 für rechts (innen normal, außen schnell). Bei zu geringer Encoderbewegung oder einem Verhältnis unter 45 % während der Kurve: Stopp, kein automatisches Wiederanfahren. Keine Bögen auf geschützten Routen. Vor engen Kurven bleibt die bestehende Drehung auf der Stelle erhalten.
- Drei konsistente LiDAR-Abgleiche können einen Halt ersetzen, maximal zweimal hintereinander. Bei aktiver Bodenaufnahme bleiben die Halte bestehen. Der Planer prüft Türöffnungen, freie Einfahrt, frühe Umwege und den Platz zum Drehen. Raumziele dürfen innerhalb des Raums bis 22 cm vor dem Ankunftspunkt enden, ohne Enddrehung. Dock und Kartenpunkte behalten ihre Vorgaben.
- `travel:<Revision>` enthält maximal 256 lokale Zeit-/Blockadehinweise, nach 30 Tagen ignoriert. Diese verändern nur die Routenkosten, keine Sperrflächen. Bei deaktivierter Option werden sie nicht verwendet. Lernwerte und flexible Ankunft sind nicht Teil des strengen Vergleichs.

```sh
XPLORER_ADAPTIVE_NAV=1 TIMING=bridge node scripts/benchmark.mjs /tmp/xp-bridge 42
XPLORER_ADAPTIVE_NAV=1 TIMING=rough node scripts/benchmark.mjs /tmp/xp-rough 2026
node --test tests/adaptive.test.ts
```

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
