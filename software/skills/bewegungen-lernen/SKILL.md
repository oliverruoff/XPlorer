---
name: bewegungen-lernen
description: Teach Alf-E short motions through manual driving, remember a completed robot gesture, and replay saved motions by name.
---

# Bewegungen lernen

Use the native robot tools below. This skill has no shell or script.

- If the user wants to demonstrate a motion, call `teach_movement` with `action=start`. Tell them to open **Cockpit → Steuerung**, drive the short sequence, release all drive buttons, and save it under a name. The user can also start the recording there. `action=status` checks progress; `action=save` with the agreed `name` saves the demonstration after the user says it is done; `action=cancel` cancels on request. The sequence may take up to five seconds once the robot starts moving. Starting an empty recording does not make the robot move.
- To learn a new named gesture yourself on request, choose an appropriate existing safe action (`gesture` with `intent=request` or a previously taught `replay_movement`). Wait for it to complete successfully and call `remember_movement` with the agreed new name. Save only the movement you actually performed. A failed movement is not a teaching example. Do not invent wheel commands or test physical moves without a user request.
- Use `list_movements` to find names and `replay_movement` with the matching name when asked to perform a named move, including “Kannst du mal nicken?”. The list includes the remaining standard gestures and taught recordings. Use the exact matching name, and prefer a taught recording over a standard gesture for the same request. Report a blocked motion accurately and do not retry automatically.
- The recording named **Nicken** replaces the built-in nod. To overwrite an existing recording, set `replace=true` on `teach_movement` save or on `remember_movement` only with the user's explicit approval. The Cockpit also offers a checkbox for overwriting.
