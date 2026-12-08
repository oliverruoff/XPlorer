# Karten-Backups

`Erdgeschoss_v1.json` enthält das vollständige LiDAR-Raster und alle Einträge
der gesicherten Version: acht Räume einschließlich Navigationszielen,
die No-Go-Zone „Treppe“ und den interessanten Ort „Wohnzimmer Tisch“.

Zur Wiederherstellung im Repository mit Node.js 24 und installierten
Abhängigkeiten ausführen. Auf dem Pi ggf. den vollständigen Pfad zum Node-Binary
aus `deploy/xplorer-web.service` verwenden:

```sh
node scripts/restore-map.ts backups/maps/Erdgeschoss_v1.json /home/xplorer/xplorer-software/data-hardware
```

Der letzte Parameter ist das Datenverzeichnis des Ziel-Dashboards
(`XPLORER_DATA`). Der Import legt bei Bedarf eine neue Revision an, ohne
vorhandene Revisionen zu überschreiben oder zu aktivieren. Wenn die neueste
Revision bereits denselben Inhalt hat, wird sie nicht noch einmal importiert.
Die Karte erscheint nach dem Neuladen unter **Karten**. Falls gewünscht,
kannst du sie unter **Versionen und Roboter** aktivieren.
