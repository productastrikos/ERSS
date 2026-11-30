# Run demo — the five use cases

What the header's **Run demo** menu plays, how each story unfolds on the dashboard second by
second, what the presenter says, and the questions the room is likely to ask, with where
the answer already is on screen. The dashboard never labels a capability ("this is our
duplicate detection"): it shows the evidence, the timeline and the decisions, and the
presenter points at them.

## The menu

| # | Item | Raised by | Where |
|---|---|---|---|
| 1 | Citizen app · Apple Watch heart-rate spike → SOS | Wearable via citizen app | Mirdif (unchanged) |
| 2 | Mall CCTV · shopper collapses | Mall security camera | City Centre Mirdif, Level 1 |
| 3 | Home thermal camera · resident collapses | Thermal sensor, senior home-care programme | Apartment, Dubai Silicon Oasis |
| 4 | Same person, two reports · plaza CCTV + 999 caller | Plaza camera, then a 999 call from the crowd | Boulevard plaza under the Burj Khalifa, Downtown Dubai |
| 5 | Two emergencies at once · mall + home | Mall camera, then thermal camera seconds later | City Centre Mirdif + DSO apartment (~12 km apart) |
| 6 | Road CCTV · collision (the existing car crash) | Road camera + witness call | Al Ruwayyah St, DSO |

Removed from the menu (still in the code, still in the automatic sequence): the stand-alone
999 AI call-taker, the Events planner, and the three extra road scenarios.

## Rules every fall follows

* **The person stays down and still for 10 seconds** before the platform calls it an
  emergency. That is the difference between a collapse and someone kneeling to pick up a bag
  or a child lying on the floor in play. On screen this is a stage of its own in the
  detection — *No movement* counting 0 → 10 s — between "fall seen" and "confirmed".
* **The feed starts a few seconds before the fall.** Security cameras keep a pre-alarm
  buffer, so the clip the room sees opens with the person walking normally, then the fall,
  then stillness. The clip is ~8 s; when it ends the player holds the last frame with live
  camera noise and a running clock, which is exactly what a still person on a live feed
  looks like. (No looping — a loop would show the person getting up again.)
* **Calls received: 0** when the alert is raised. The camera got there first.

Timeline of one fall (seconds from *Run demo*):

| t | Feed | Detection panel | Elsewhere |
|---|---|---|---|
| 0 | PRE-ALARM tag: person walking, hand to chest | Stage 1 *Sensor* | Map flies to the site; the feed opens on the map; line under it: *Fall seen · tracking the person* |
| 5 | Tag turns LIVE: person on the floor | Stage 2 *Stillness* | Line under the feed: *No movement · 1 s of 10 s* with a filling bar |
| 8 | Clip ends, last frame held, grain + clock keep running | counting… | |
| 15 | Still | Stage 3 *Validate* — corroboration rows; "None for 10 s" row appears | *Down and still 10 s · confirming* |
| ~17.5 | Still | Stage 4 *AI* — verdict, confidence, ruled-out list, floor stack | |
| ~20 | Still | Stage 5 *Alert* | Alert sound + popup, "no call received" |
| ~21.5 | Still | Stage 6 *Response* — SOP with steps ticking themselves | *Incident INC-… opened · no call received*; incident panel opens, AI ranks crews, ambulance sent ~10 s later; the feed closes when the job is sent |

Clicking the line under the feed opens the full detection panel (evidence, stillness, validation,
verdict, floor stack, procedure). Stage hold times are data on each scenario
(`server/sim/scripts/demoScenarios.js` — `HOLD`, `PERSON_STAGES`); if the real clip has the
person land later or earlier than 5 s, change `downAtSec` and `sensor` to match.

---

## 1 · Citizen app — Apple Watch (unchanged)

The demo citizen's watch reads a resting heart rate, then a climb to ~168 bpm with SpO₂
sagging; the citizen app raises an SOS carrying the vitals; the AI dispatches; the vitals
keep streaming to the crew and the receiving hospital.

## 2 · Mall CCTV — shopper collapses (City Centre Mirdif)

**Story.** A man in his fifties walking along the Level 1 concourse slows, presses a hand to
his chest, lowers himself to the floor and lies still. Shoppers in the background do not
notice. No one calls.

**What the dashboard shows**
* Feed from *CCM-L1-CAM-14 · Level 1 concourse* (pre-alarm buffer → live).
* Evidence rows: posture change standing → lying in 1.4 s; hand to chest before the fall;
  no movement 10 s; nobody attending; calls received 0.
* Corroboration: second mall camera (opposite angle) confirms; mall people-count shows
  normal footfall (not a crowd/fight); mall security console notified.
* Verdict: *Person collapsed — possible cardiac*, ruled out: *sitting/kneeling*, *lying on
  a bench*, *child at play* (body size), *slip and got up*.
* Floor stack: City Centre Mirdif, **Level 1**, nearest entrance and lift for the stretcher,
  nearest AED.
* SOP: mall security sent with the AED, lift held at ground, entrance gate given to the crew.
* Incident P1, AI picks the ALS crew (Mirdif Ambulance Point 83), crew route ends at the
  mall entrance, hospital pre-alerted.

## 3 · Home thermal camera — resident collapses (DSO apartment)

**Story.** A 74-year-old woman who lives alone is enrolled in a senior home-care programme;
a thermal sensor in her living room watches for falls. She walks from the kitchen, stops,
clutches her chest and sinks to the floor. The thermal image shows her body heat, and as she
lies there the floor under her warms into a heat print while her hands and feet fade slightly
— the change is in the video itself.

**What the dashboard shows**
* Feed from *HOME-TH-0704 · living room (thermal)* — no identifiable image, only heat.
* Evidence rows: heat signature 1 person; posture change upright → floor; no movement 10 s;
  floor heat print forming under the body; household: lives alone; calls received 0.
* Corroboration: programme record (age 74, hypertension, blood thinner — head-injury risk);
  second room sensor shows nobody else home; door sensor: no exit/entry in 2 h.
* Verdict: *Resident fallen, not getting up*, ruled out: *lying on sofa/bed*, *pet*, *sitting
  on floor*, *person left the room*.
* Floor stack: building, **floor 7, apt 704**; access via building security / key safe.
* SOP: caseworker and next of kin notified, building security opens the door, lift held.
* Incident P1; the medical history goes to the crew and the hospital with the pre-alert.

## 4 · Same person, two reports — plaza CCTV + 999 caller

**Story.** On the busy Boulevard plaza under the Burj Khalifa a man in a white shirt slows,
holds his chest, kneels and lies down; the people around him stop and open into a circle. The
plaza camera raises it (same 10 s rule) and the AI dispatches Medic 17 from Downtown Station,
under two minutes away. 12 s after the incident opens, someone in that circle dials 999.

(Downtown is outside the original DSO–Mirdif trial area, so the trial fleet has a ninth
ambulance for it: Medic 17, ALS, at Downtown Station — `server/config/poc.js`.)

**What the dashboard shows**
* The fall detection like use case 2, in a crowd: evidence rows add the crowd ("7 stopped
  within 3 m — crowd opening into a circle") and the verdict rules out a street performance.
* The procedure: plaza security to the patient with the AED, a lane opened through the crowd
  for the stretcher.
* 12 s after the incident opens, a **live call card** appears — top-left on the Live
  operations map, or in the dock bottom-left on the Dashboard: the transcript types in word by
  word — the AI answering, the caller describing a man down on the plaza.
* Within two lines the card shows the match: *Linked to INC-… · 35 m from the camera event ·
  13 s after it was raised*. The AI tells the caller the ambulance is already coming and how
  far, asks the breathing questions, and coaches. The incident panel shows the same call as
  the *AI call log* with "why it is the same incident" (distance, time apart, what was said).
* The *same incident, second report* alert goes to the bell and is spoken; it does not pop
  up over the card. Detection panel: *Calls received 0 → 1*.
* End of call: handling list — one incident, no second ambulance, priority stands (or is
  raised if the caller says he is not breathing), what the caller added is in the record.
* The call card collapses into the incident; the full log stays under the incident.

## 5 · Two emergencies at once — mall + home

**Story.** The mall collapse (use case 2) is raised; 8 s later, 12 km away, the home thermal
sensor raises the resident's fall (use case 3). Two P1s, two places, one room.

**What the dashboard shows**
* Both feeds on screen at once, each with its own stillness count; the map frames both sites.
* **Two incident panels, side by side.** The mall incident opens in the panel on the right; when
  the flat's incident opens 8 s later it gets its own panel on the LEFT instead of replacing the
  first. Each shows its own AI log — candidates weighed, ambulance chosen, hospital — so the room
  watches the AI handle both at once. The map's controls and feeds step in from under the left
  panel; the map frames both sites in the space between.
* Map chip: *2 emergencies at once · 0 crews sent · no crew on two jobs*, then *2 crews sent*.
* Two incidents in the queue, both P1; they are **not** merged into one event (too far apart
  and unrelated — shown by the absence of a cluster, unlike the road major incident).
* Two different crews from two different stations; no ambulance offered to both; the
  remaining fleet's coverage shown afterwards.
* Two different hospitals if load says so.
* Both SOPs run in parallel: mall security on one, building security + caseworker on the other.

## 6 · Road CCTV — collision (unchanged, moved last)

---

## Questions the room will ask — and where the answer is on screen

| Question | Where it is answered |
|---|---|
| What if the person just lay down, knelt, or was tying a shoe? | *No movement 10 s* stage; verdict's ruled-out list |
| How do you avoid false alarms? | Corroboration rows (second camera / second sensor), confidence on the verdict, mall security verification step in the SOP |
| How did you see the fall if the detection fired after it? | Feed opens on the pre-alarm buffer (label on the feed) |
| Is the home camera filming people in their house? | Thermal feed: heat only, no faces; enrolment shown as a programme record (consent) |
| Can a thermal camera measure body temperature? | It reads skin surface heat, not core temperature; the visible change is the floor heat print and cooling extremities, not a fever reading |
| How does the crew get into a mall / a locked flat? | Floor stack: level, entrance, lift held, key safe / building security in the SOP |
| Who else is told? | SOP steps ticked by the platform: mall security + AED; caseworker + next of kin |
| Does the hospital know who the patient is? | Home case: programme record goes with the pre-alert; mall case: unknown adult, estimated age |
| What if someone calls as well? | Use case 4: call linked, no second incident, no second ambulance, calls received 0 → 1 |
| What if two things happen at once? | Use case 5: two crews, nobody double-booked, two hospitals |
| How is this different from the road crash? | Same engine, different sensors — the detection panel has the same six stages |
| How fast is it? | Detected-at vs incident-opened time on the detection; *calls received 0* |
| What if the camera feed drops? | Feed shows NO SIGNAL with the camera id, never a black frame |
| Where does the video come from in a real deployment? | Camera id and location on the feed (RTSP/ONVIF from the mall's VMS, analytics at the edge) — say it, the screen shows the camera id |

---

## Gemini (Veo) prompts for the clips

Generate in Gemini with Veo, 16:9, 8 seconds. Ask for **no audio / no speech**. Download as
MP4 and save into `web/public/media/` with exactly these names. Re-generate until the person is
**completely motionless for the last 3 seconds** — the player freezes the last frame, so any
movement at the end will look like a jump.

### `mall_fall_cam.mp4` — use cases 2 and 5

```
Security CCTV footage from a fixed camera mounted high on the ceiling of a modern shopping
mall in Dubai, looking down at a 45-degree angle along a wide upper-level concourse.
Polished pale marble floor, glass shopfronts with warm lighting on both sides, a glass
balustrade on the left, a few shoppers far in the background walking away from the camera.
Slight wide-angle lens distortion, mild compression, slightly desaturated, realistic
surveillance look, 1080p, 25 fps. The camera never moves, never zooms, no cuts.

0–2 s: a man in his fifties, short dark hair, light blue shirt and grey trousers, carrying a
small shopping bag, walks toward the camera at a normal pace in the middle of the concourse.
2–4 s: he slows, stops, presses his right hand flat against the centre of his chest, bends
forward slightly and drops the bag.
4–5.5 s: he lowers himself onto his knees and then slumps onto his side and rolls onto his
back on the floor, arms falling loosely beside him.
5.5–8 s: he lies completely still on the floor, no movement at all. The background shoppers
keep walking away and do not notice.

No text, no timestamp, no logos, no watermark, no on-screen graphics, no music, no audio.
```

### `home_thermal_cam.mp4` — use cases 3 and 5

```
Footage from a fixed thermal imaging camera mounted in the top corner of a small apartment
living room, looking down at the room. Rendered in an "ironbow" thermal palette: cold
surfaces deep purple and blue, room-temperature furniture dark violet, warm objects orange,
hot objects bright yellow-white. A sofa, a coffee table, a rug, a doorway to a kitchen on the
right. A TV on the wall glows faint orange; a kettle in the kitchen doorway is a small
bright spot. Slight sensor noise, soft edges typical of a thermal sensor, 16:9, realistic
thermal surveillance look. The camera never moves, no zoom, no cuts.

0–2 s: an elderly woman, seen only as a glowing yellow-white human heat silhouette with no
facial detail, walks slowly from the kitchen doorway toward the sofa.
2–4 s: she stops, raises one hand to her chest, sways and bends forward.
4–5.5 s: she sinks to her knees and slumps onto her side on the rug in front of the sofa.
5.5–8 s: she lies completely motionless. While she lies there the floor under her body
slowly warms into a soft orange halo spreading outward around her silhouette, and her hands
and feet gradually fade from yellow to darker orange as they cool. Her torso stays bright.
No movement of the body at all.

No text, no numbers, no temperature scale, no timestamp, no watermark, no audio.
```

(Veo draws digits badly, so the prompt keeps numbers out; the temperature change is the
colour change. If a scale bar is wanted, add: "a plain vertical colour gradient bar on the
right edge, purple at the bottom to white at the top, without numbers".)

### `park_fall_cam.mp4` — use case 4 (the Downtown plaza)

The park clip could not be generated; the file of this name now holds the Downtown plaza clip
made with this prompt instead (the scenario was rewritten to match it):

```
Static high-angle security camera footage of a busy pedestrian street plaza in Downtown Dubai at
golden hour, with the Burj Khalifa rising in the background … one man in a white shirt,
mid-frame, slows down and stops, presses his hand flat against his chest … around second 5 he
lowers himself to his knees and then lies down on the pavement. Nearby people notice, stop and
turn toward him, and the crowd opens into a small circle around him. … a slow, smooth, subtle
push-in of about 15 percent … no on-screen text or graphics.
```

**The clips as delivered** are 10 s each. The person reaches the floor at about 6 s (mall,
home) and 6.5 s (plaza); `holdAt(…)` in `server/sim/scripts/demoScenarios.js` holds the
sensor stage until then, so the "No movement" count starts as the room sees them land. In the
mall clip the man ends slumped sitting on the floor rather than lying flat, and the evidence
says so; regenerate it if he must lie down.

**Watermarks.** The generator stamps a mark bottom-right and sometimes burns a word in top-left
("ironbow" on the thermal clip). The console zooms these feeds 1.25× about a point 40% in from
the top-left (`.cctv-once video` in `web/src/shared/ui/ui.scss`), which removes both corners
and keeps the person in frame.

Target ≤ 5 MB per file (`ffmpeg -i in.mp4 -vf scale=-2:720 -c:v libx264 -crf 28 -an out.mp4`).
