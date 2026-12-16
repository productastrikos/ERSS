# Changelog

Every change to the contract, newest first. Bump the version when a field, endpoint, limit or
rule changes. Inside `0.x` changes are additive; a breaking change needs a new major version
and a note here.

## 0.4.0 — 2026-12-04 — why it is a fall, demo mode, stopping an alert

- Added: `kinematics` (torso angle before/after, peak descent in body-heights/s, peak tipping
  speed, descent time, and the rule's thresholds) on detections and heartbeat cameras. ERSS
  shows each as an evidence row with the threshold and why it matters, and computes the
  verdict's "ruled out" answers from them.
- Added: `demo { on, source: manual | screen_detected, confidence, note }` — a fall played on a
  screen; run in full like `test`, labelled DEMO MODE everywhere.
- Added: `privacy { faceBlur }`; heartbeat `calibration { cameraHeightM, stillThresholdSec, … }`.
- ERSS: "Stop alert — not a real incident" in the console; `withdrawn` after confirmation now
  stands the response down (supersedes D-008 for this deployment). Status may be `stopped`.

## 0.3.0 — 2026-12-03 — built for a bad network

- Added: `delivery.queuedSec` / `attempt` on detections; ERSS treats an alert queued longer than
  `EDGE_LATE_AFTER_SEC` (300 s) as a **late report**: shown, labelled, automatic dispatch held.
- Added: `test: true` (device console "Send test alert"): labelled TEST, run in full.
- Added: `X-Clip-Quality: quick | full`: a small clip first on a slow link, replaced by the full one.
- Added: heartbeat `link` block (uplink, queue); idle heartbeat every 5 s; device offline after 20 s.
- ERSS: an event it forgot (restart between alert and clip) is found again through its incident.
- Device (reference edge node): disk outbox with no network give-up, urgent and bulk lanes,
  keep-alive, uplink-sized snapshots/previews/clips, preview only while somebody is down.

## 0.2.0 — 2026-12-03 — implemented on ERSS

The ERSS side is built (`server/routes/ingest.js` and the services it calls). For GITEX GLOBAL
2026 (8–11 Dec, Dubai Exhibition Centre, Expo City Dubai) a **laptop at the stand** plays the
edge device: it runs its own fall detection (YOLO pose + a fall state machine, ONNX Runtime on
the CPU) and pushes to ERSS by this contract. Details: contract §10.

- Added: `phase` on `POST /api/ingest/detections` — `fall` (start, stillness counted live) then
  `person_down` (confirm → alert → incident). One `eventId` for both.
- Added: `people_down_changed` follow-up; `person_recovered` / `withdrawn` before confirmation
  cancel the detection (no incident).
- Changed: heartbeat every **1 s** with optional `preview` JPEG; offline after 10 s.
- Added: `response` (unit, state, ETA) on `GET …/{eventId}`.
- Decided: the incident's place comes from ERSS's camera registry; the device's `location` is
  informational. GITEX camera `GITEX-DEC-CAM-01`, device `gitex-edge-01`.
- ERSS: two GITEX standby ambulances (Medic 50, Medic 51) on Exhibition Boulevard; edge
  incidents are never clustered with each other; the console plays the evidence clip from a
  signed link.


## 0.1.0 — 2026-12-01 — DRAFT

First proposal. **Nothing is implemented.**

- Added: the integration pack — overview, contract, clip requirements, sequence and timing,
  security, testing checklist, edge system profile, questions and decisions logs.
- Proposed endpoints: `POST /api/ingest/detections`, `PUT /api/ingest/detections/{eventId}/clip`,
  `GET /api/ingest/detections/{eventId}`, `POST /api/ingest/detections/{eventId}/events`,
  `POST /api/ingest/heartbeat`.
- Proposed authentication: per-device `X-Api-Key` over TLS.
- Proposed fallback: an ERSS-side bridge that reads the edge's existing WebSocket stream.
