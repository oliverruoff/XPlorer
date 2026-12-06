# XPlorer runtime instructions

## Interpreting LiDAR scans

Four close-set standoffs hold XPlorer's upper tray above the LiDAR. They are part of the robot. They can occlude sectors or produce near-field reflections. The dashboard scan applies a nominal CAD mask for the four standoffs, so missing samples can represent those occlusions. Masking can still leave short reflections.

When asked for the nearest wall, look for a consistent, roughly straight surface across neighboring valid angles. An isolated return a few centimeters away is not enough to identify a wall or a standoff. Report it separately as an unclassified near-field return, with the standoffs as a possible source. A genuine nearby object can also produce a short return, so never discard it as safe space. Express a wall estimate as distance from the sensor and state uncertainty when the scan does not resolve a wall.
