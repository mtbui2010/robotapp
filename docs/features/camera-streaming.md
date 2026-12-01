# Camera streaming (multiple viewers)

<!-- Moved verbatim from CLAUDE.md (lines 776-815) on 2026-10-30; links rebased to docs/features/. -->

`/ws/camera/<connect_id>` runs **one worker thread per camera**, shared by every
browser watching it ([robot_agent/api/camera.py](../../../robot_agent/robot_agent/api/camera.py)).
Each websocket used to start its own thread keyed by `connect_id`, so a second
browser tore down the first one's stream and `CameraCell`'s 1.5 s auto-reconnect
tore it back — two dashboards on one robot spent their time restarting each
other's streams (and 3 s per round joining threads), which is what made
*everything* on the robot feel slow, not just the video.

The worker now:

- encodes a frame **once per distinct depth setting** and sends the same JSON to
  every subscriber sharing it. Settings (`depth_mode`, `depth_range`) stay
  per-client, so one browser's one-shot raw-depth save does not push raw frames
  at the others;
- **skips encoding when no new frame arrived** — `TopicAgent.rev_seq`
  ([connect/ros/node.py](../../../robot_agent/robot_agent/connect/ros/node.py)) is
  bumped per message received. A viewer that just joined still gets the frame
  the worker is holding, rather than a blank panel on a stalled camera;
- **drops frames** for a client whose previous send has not completed, instead
  of queueing sends into the event loop shared with `/ws/agent` and all HTTP;
- lingers 15 s after the last viewer leaves, so a page reload or a grid ↔ tab
  switch reuses the worker instead of rebuilding it.

CPU no longer scales with the number of dashboards.

`GET /connects/status` is cached the same way: the `DevicePanel` polls it every
10 s *per browser* and a probe actively pings every device (a 1 s TCP connect for
an unreachable webrtc camera), so `DeviceManager.get_status()` now serves a
result cached for 5 s — one probe for all dashboards. The cache is dropped
whenever the device set changes (add / remove / location switch), a probe that
straddles such a change is discarded rather than cached, and a second caller
arriving mid-probe is served the previous result instead of queueing behind it.
`?fresh=1` forces a re-probe.

One cost from the same investigation is still **not** addressed: `kcare_robot`'s
`make run` passes `--reload` to uvicorn, which watches the whole (sshfs-mounted)
tree.

## Camera chips on the Cameras / Map row (2026-11-13)

The camera chips are drawn ON the page's `Cameras | Map` row (that pair is a two-icon switch, 📷 / 🗺️) (between the robot / site badges and **Cancel**), not on a row of their
own: `page.tsx` leaves an empty slot there and `CameraFeed` portals its toolbar into it (`toolbarSlot`); on the Map tab the
chips are gone. With no slot the toolbar is drawn under the tabs as before. The slot scrolls sideways when the window is narrower
than its content. The views are ONE drop list (`📷 3/5 ▾`, `components/PopoverButton.tsx`) next to the Tab | Grid switch, not a chip each (about 140 px instead
of 500): **Tab** layout picks the one shown (radio, closes on pick), **Grid** layout ticks the ones shown (`3/5` = shown / all).
Camera rows can be dragged to reorder; the `webcam → observe` checkbox and its device picker are at the bottom of the list, and
`observe` is a row once the webcam is on.

### Grid layout (before: chips, a checkbox before that)

In the Cameras tab, with the **Grid** layout every view (each camera, `log_image`, `observe`) is a small chip that shows / hides it in the
grid (blue = shown); it was a checkbox plus a label. Chips can still be dragged to reorder. The **Tab** layout keeps the tabs.
The webcam used as the `observe` view is switched on with the `webcam` checkbox (a phone through DroidCam / Iriun works too); its
device picker is at most 7 rem wide. The row stays one line (it scrolls sideways when the window is narrower than its content).

## Switching robots

Picking another robot in the Robot Agent drop-down (or editing the active robot's name or URL) rebuilds the camera, map and data panels for it
at once: `lib/useRobotEpoch.ts` counts the `ROBOT_CHANGED_EVENT` (fired by `api.setActiveRobot`), and `page.tsx` uses the count as a React `key`
on `CameraFeed`, `MapPanel` and `DataPanel`, so every camera socket is closed and opened again on the new robot's URL. Before this, a robot
that had a camera with the same id (for example `head_camera`) kept the old socket and the picture of the old robot until F5. The old robot's
device list is cleared when the robot is picked, so its cameras are neither drawn nor opened for the new one.

There is no Connect button. The panel connects when it opens, picking a robot connects to it (an unreachable robot is rolled back to the previous one),
and while the active robot does not answer it tries again every 5 s (the badge shows `Unreachable` until it does).

## Images per row in the grid

In Grid layout the toolbar has a **Columns** picker (1 to 6; default 2). The choice is saved in the browser (`localStorage` key
`robotapp_grid_columns`, one value for all tabs of the browser) and read again when the page opens, so the next visit starts with it. A missing,
non-numeric or out-of-range saved value gives 2 (or the nearest limit). Code and tests: `lib/gridColumns.ts`, `scripts/test_lib.mjs`.
