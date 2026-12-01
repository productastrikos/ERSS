# 06 · Testing together and the go-live checklist

We test in small steps. Each step proves one thing, and the next step is not started until the
previous one passes. Nothing here can be run until the ERSS side exists — the order below is the
plan for when it does.

## Stage 0 — Paperwork *(no code)*

- [ ] Edge team has filled in [07-EDGE-SYSTEM-PROFILE.md](07-EDGE-SYSTEM-PROFILE.md)
- [ ] The open items in [QUESTIONS.md](QUESTIONS.md) that block building are answered
- [ ] The decisions in [DECISIONS.md](DECISIONS.md) that the build depends on are **Agreed**
- [ ] ERSS has registered the device and its cameras (place, floor, room, bearing)
- [ ] ERSS has issued the device API key through a secure channel
- [ ] A test (staging) host or a test flag has been agreed, so rehearsals do not pollute real data

## Stage 1 — Connectivity

| Test | Expected |
|---|---|
| Edge sends `POST /api/ingest/heartbeat` with a **wrong** key | `401` |
| Edge sends it with the **right** key | `204`; the device shows **online** in ERSS |
| Stop the heartbeat for 90 s | The device shows **offline** |

## Stage 2 — Alert without a clip

| Test | Expected |
|---|---|
| Send the example alert ([`examples/person-down-event.json`](examples/person-down-event.json)) with `"test": true` | `202`; pop-up, detection panel and incident appear on the dashboard within seconds |
| Send the **same** `eventId` again | `200`; **no** second incident |
| Send an alert for a `cameraId` that is not registered | `403` |
| Send an alert missing `confidence` | `422` naming the field |
| `GET /api/ingest/detections/{eventId}` | `incident_created` and an `incidentRef` |

## Stage 3 — The clip

| Test | Expected |
|---|---|
| `PUT` a correct clip ([03](03-CLIP-AND-SNAPSHOT-REQUIREMENTS.md)) | `201`; the dashboard panel now **plays** it |
| `PUT` it **before** the alert | `404`; success after the alert is accepted |
| `PUT` an `mp4v` (non-H.264) clip | Stored, but the panel shows **"no signal"** — this is the failure to avoid |
| `PUT` a file over 25 MB | `413` |
| `PUT` a different clip for the same event | `200`; the panel shows the new one |

## Stage 4 — A real fall on a real camera

Stage a fall with a volunteer, on the actual camera, in the actual place. For each run record:

| Measure | Target ([04](04-SEQUENCE-AND-TIMING.md)) | Run 1 | Run 2 | Run 3 |
|---|---|---|---|---|
| Fall → alert received by ERSS | ≈ 10.5 s | | | |
| Fall → pop-up on screen | ≈ 11.5 s | | | |
| Fall → clip playable | ≈ 15 s | | | |
| Clip shows the fall **and** the full stillness? | yes | | | |
| False positive when the volunteer sits, kneels, ties a shoe, bends? | none | | | |
| Volunteer gets up at 8 s — is anything sent? | no | | | |

## Stage 5 — Failure drills

- [ ] Pull the network cable during an alert → the alert arrives **late** with its original times
- [ ] Restart the edge device between alert and clip → the clip is still delivered
- [ ] ERSS returns `503` → the edge retries with back-off, no duplicate incident
- [ ] Wrong clock on the edge (+90 s) → ERSS records the skew, the timeline stays coherent
- [ ] Revoke the key → `401`; rotate to a new key without losing an event
- [ ] Two falls on two cameras within seconds → two incidents, both with their own clip

## Stage 6 — Demonstration rehearsal and go-live

- [ ] Three consecutive end-to-end rehearsals pass at the venue, on the venue network
- [ ] The rehearsal events are flagged `test` and have been cleaned up afterwards
- [ ] Dashboard, edge device and the demonstrator's laptop clocks agree (NTP)
- [ ] Heartbeat is **online** for a full hour before the demonstration
- [ ] A backup plan exists if the venue network fails: the recorded-clip demonstration in ERSS
      still works on its own
- [ ] Both teams have each other's on-call contact for the event *(add to the profile; do not
      put personal details in this repository)*
- [ ] The key used for the event is a fresh one, and the rehearsal key is revoked afterwards

## Reporting a problem

Quote the **`eventId`**, the **time**, and the **`X-Request-Id`** if you set one. ERSS can find
the event from any of them. Put the problem in [QUESTIONS.md](QUESTIONS.md) or open a GitHub
issue labelled `edge-integration`.
