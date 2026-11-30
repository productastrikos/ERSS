# CCTV media

Clips served at `/media/…` and played by the camera popups and the detection panel.
The camera estate that references them is `server/data/reference/cameras.js`.

## The four clips the opening sequence needs

These are **not in the repo yet** — generate them and drop them in with exactly these
names. Until they are here the console shows `NO SIGNAL` with the camera id, which is
deliberate: a missing feed must never render as a black rectangle, because on a video
wall that is indistinguishable from a working camera pointed at a dark room.

| File | Camera | What it shows |
|---|---|---|
| `rw_crash_cam_a.mp4` | `RTA-CAM-101A` | DSO Central Roundabout, north mast looking south — the collision |
| `rw_crash_cam_b.mp4` | `RTA-CAM-101B` | The same collision, south-east mast looking north-west |
| `nest_f3_cam_a.mp4` | `NEST-F3-CAM-07` | The NEST F3 server room, cold aisle — the collapse |
| `nest_f3_cam_b.mp4` | `NEST-F3-CAM-08` | The same collapse seen from the F3 corridor through the glass |

Each pair must agree with itself: same vehicles or same person, same clothing, same
lighting, same moment. The second angle is what takes the detection's confidence from
0.6 to 0.9 in the panel, so two clips that disagree undermine the thing they are there
to support.

**Format.** 16:9, 720p is plenty, ~8 s, no audio track needed (everything plays muted),
no burned-in timestamp or watermark — the console draws its own overlay. Keep the first
couple of seconds calm so the clip reads as an ordinary feed before the incident.

**Size.** Target ≤ 5 MB each. `traffic_cctv_1.mp4` in this folder is 208 MB and the folder
is 836 MB in total, which is already too heavy for a proxied origin; the whole folder
wants a `-crf 28`, 720p pass before the next deployment.

## The person-down clips (Run demo 2–5)

Generate with the Gemini (Veo) prompts in `docs/16-DEMO-USE-CASES.md` and drop them in with
exactly these names. 8 s each; the person must be **completely still for the last 3 s** —
the console plays these ONCE and holds the last frame (a loop would show them getting up).

| File | Camera | What it shows |
|---|---|---|
| `mall_fall_cam.mp4` | `CCM-L1-CAM-14` | City Centre Mirdif, Level 1 concourse — a man holds his chest and goes down |
| `home_thermal_cam.mp4` | `HOME-TH-0704` | Thermal view of a living room — an elderly woman collapses; floor warms under her |
| `park_fall_cam.mp4` | `DTD-CAM-07` | Downtown Dubai Boulevard plaza under the Burj Khalifa — a man collapses in the crowd (file name kept from the park version) |

Each is 10 s; the person lands at ~6 s (mall, home) and ~6.5 s (plaza). If a new clip lands
at a different moment, change the `holdAt(…)` value for that scenario in
`server/sim/scripts/demoScenarios.js`, so the "No movement" count starts when the room sees
them land. The console crops the generator's corner watermark (`.cctv-once video`, ui.scss).

## The existing clips

`traffic_cctv_1…13.mp4`, `traffic_jam_cctv_1.mp4` and `traffic_accident_cctv.mp4` came
from the DSO build. They are used as the idle feeds for junction cameras — what a camera
shows when nothing is happening on it.
