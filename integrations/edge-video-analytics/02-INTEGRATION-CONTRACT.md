# 02 · Integration contract — v0.2

> **Implemented on the ERSS side** (server `routes/ingest.js`, `services/ingest.js`,
> `services/edge.js`, `services/evidence.js`). Sections 1–9 are the v0.1 proposal; what v0.2
> added or changed is in **§10**, and where they differ §10 wins. v0.3 is **§11**, v0.4
> (kinematics, demo mode, face blur, stopping an alert) is **§12**. Put objections in
> [QUESTIONS.md](QUESTIONS.md).

## 1. Principles

1. **Push, not pull.** The edge sends to ERSS. ERSS never calls into the edge network.
2. **Two messages.** An *alert* (small JSON, sent at once) and a *clip* (MP4, sent right after).
3. **Idempotent.** Every event has an `eventId`. Sending the same event twice is harmless.
4. **The edge reports what it saw; ERSS decides what it means.** No incident kind, priority or
   address is accepted from the edge.
5. **Silence must be visible.** The edge sends a heartbeat so that "no alerts" can be told apart
   from "edge is down".

## 2. Connection

| | |
|---|---|
| Base URL | `https://erss-api.astrikos.xyz:8443` *(confirm before go-live; a staging host may be provided for testing)* |
| Transport | HTTPS only, TLS 1.2+. Plain HTTP is refused |
| Direction | Edge → ERSS only (outbound HTTPS from the venue) |
| Auth header | `X-Api-Key: <DEVICE_API_KEY>` — one key per device, issued by the ERSS team, rotatable |
| Content types | `application/json` for alerts, events and heartbeats; `video/mp4` for clips |
| Optional header | `X-Request-Id: <any string>` — echoed in ERSS logs to help trace a problem together |
| Errors | `{ "error": { "code": "validation_failed", "message": "…", "detail": { … } } }` |

## 3. Endpoints

| Method | Path | Purpose | Success |
|---|---|---|---|
| `POST` | `/api/ingest/detections` | **Raise** a detection (the alert) | `202` (first time) · `200` (same `eventId` again) |
| `PUT` | `/api/ingest/detections/{eventId}/clip` | **Attach** the evidence clip | `201` (stored) · `200` (replaced) |
| `GET` | `/api/ingest/detections/{eventId}` | Ask what ERSS did with an event | `200` |
| `POST` | `/api/ingest/detections/{eventId}/events` | Follow-up facts (*person moved*, *got up*, *withdrawn*) | `201` |
| `POST` | `/api/ingest/heartbeat` | "I am alive and these cameras are healthy" | `204` |

### 3.1 `POST /api/ingest/detections` — the alert

Send this **as soon as the stillness threshold is met**. Do **not** wait for the clip.

```json
{
  "schemaVersion": "0.1",
  "eventId": "edge01-cam01-20261201T063712Z-0001",
  "deviceId": "edge-01",
  "cameraId": "cam-01",
  "type": "person_down",
  "fallAt": "2026-12-01T10:37:02.400+04:00",
  "detectedAt": "2026-12-01T10:37:12.700+04:00",
  "stillSec": 10.3,
  "confidence": 0.93,
  "rule": { "stillThresholdSec": 10 },
  "people": { "inView": 1, "within5m": 0 },
  "posture": { "before": "standing", "after": "lying", "descentMs": 1600 },
  "model": { "name": "pose-fall", "version": "1.4.2" },
  "evidence": [
    { "label": "Posture", "value": "Standing → lying in 1.6 s", "anomalous": true },
    { "label": "Movement since", "value": "None for 10.3 s", "anomalous": true }
  ],
  "snapshot": { "mime": "image/jpeg", "capturedAt": "2026-12-01T10:37:12.600+04:00", "dataBase64": "<…≤200 KB…>" },
  "clip": { "willFollow": true, "startAt": "2026-12-01T10:36:54.400+04:00", "endAt": "2026-12-01T10:37:14.700+04:00", "codec": "h264" }
}
```

| Field | Type | Req. | Meaning |
|---|---|---|---|
| `schemaVersion` | string | no | `"0.1"`. Lets us evolve the contract safely |
| `eventId` | string, 8–64 chars `[A-Za-z0-9._:-]` | **yes** | Unique per physical event. **Reuse the same value on every retry** |
| `deviceId` | string | **yes** | The device, as registered in ERSS. Must match the API key |
| `cameraId` | string | **yes** | The camera, as registered in ERSS |
| `type` | string | **yes** | `person_down` in v0.1. Reserved for later: `fire`, `crowd`, `fight` |
| `test` | boolean | no | `true` for rehearsals. ERSS tags the incident as test data so analytics are not distorted, and a reset removes it ([D-012](DECISIONS.md)) |
| `fallAt` | ISO 8601 | **yes** | When the person reached the floor |
| `detectedAt` | ISO 8601 | **yes** | When the stillness threshold was met — the moment you raise it |
| `stillSec` | number | **yes** | Seconds with no movement at `detectedAt` |
| `confidence` | number 0–1 | **yes** | Model confidence that this is a genuine person-down |
| `rule.stillThresholdSec` | number | no | The rule that fired (e.g. 10) — shown to the operator |
| `people.inView` / `people.within5m` | integers | no | Used for *"nobody attending"* in the evidence |
| `posture` | object | no | `before`, `after`, `descentMs` |
| `model` | object | no | `name`, `version` — recorded for audit |
| `evidence` | array ≤ 12 | no | `{ label, value, anomalous? }` rows shown verbatim in the detection panel |
| `snapshot` | object | no | One JPEG still, **≤ 200 KB decoded** — instant visual proof before the clip arrives |
| `clip` | object | no | Announces a clip is coming: `willFollow`, `startAt`, `endAt`, `codec` |

**Never sent, and ignored if sent:** latitude/longitude, address, floor, incident `kind`,
`priority`. ERSS resolves the place from the camera registry and applies its own triage
([DECISIONS.md](DECISIONS.md) D-003, D-006).

**Response `202 Accepted`** (first time) / **`200 OK`** (the same `eventId` again, unchanged):

```json
{
  "eventId": "edge01-cam01-20261201T063712Z-0001",
  "detectionId": "DET-3F9A12BC",
  "status": "accepted",
  "receivedAt": "2026-12-01T10:37:12.950+04:00",
  "clip": {
    "expected": true,
    "uploadUrl": "/api/ingest/detections/edge01-cam01-20261201T063712Z-0001/clip",
    "maxBytes": 26214400,
    "acceptTypes": ["video/mp4"]
  }
}
```

`202` means *received and queued for processing*, **not** *incident created*. The incident
appears on the dashboard about a second later; use §3.3 if you want to confirm it.

### 3.2 `PUT /api/ingest/detections/{eventId}/clip` — the evidence clip

```
PUT /api/ingest/detections/edge01-cam01-20261201T063712Z-0001/clip
X-Api-Key: <DEVICE_API_KEY>
Content-Type: video/mp4
Content-Length: 3187402
X-Clip-Start: 2026-12-01T10:36:54.400+04:00
X-Clip-End:   2026-12-01T10:37:14.700+04:00
X-Content-SHA256: <optional hex digest of the body>

<raw MP4 bytes>
```

- Send it **after** the alert was accepted. A `404` on the clip means the alert has not arrived
  yet — wait a second and retry.
- Raw bytes in the body — **not** base64, **not** multipart.
- Size ≤ **25 MB**. The clip MUST be playable in a browser — see
  [03-CLIP-AND-SNAPSHOT-REQUIREMENTS.md](03-CLIP-AND-SNAPSHOT-REQUIREMENTS.md).
- If `X-Content-SHA256` is present, ERSS verifies it and answers `422` on a mismatch.
- Uploading again for the same `eventId` **replaces** the clip (e.g. a better encode).

**Response `201 Created`:**

```json
{ "eventId": "…", "clipId": "CLP-7C21D0AE", "bytes": 3187402, "durationSec": 20.3, "status": "stored" }
```

ERSS stores the clip in its own evidence archive and announces the change live, so a dashboard
that already shows the incident gains its video without a refresh.

### 3.3 `GET /api/ingest/detections/{eventId}` — what did ERSS do?

```json
{
  "eventId": "…",
  "detectionId": "DET-3F9A12BC",
  "status": "incident_created",
  "incidentRef": "INC-261201-0042",
  "receivedAt": "2026-12-01T10:37:12.950+04:00",
  "clip": { "status": "received", "bytes": 3187402, "receivedAt": "2026-12-01T10:37:15.800+04:00" }
}
```

`status`: `accepted` → `processing` → `incident_created` (or `rejected`, with a reason).
`clip.status`: `none` · `expected` · `received` · `failed`.

### 3.4 `POST /api/ingest/detections/{eventId}/events` — follow-up facts *(optional but recommended)*

```json
{ "type": "person_moved", "at": "2026-12-01T10:37:31.000+04:00", "note": "Movement resumed" }
```

| `type` | Meaning |
|---|---|
| `person_moved` | Movement was detected again after the alert |
| `person_recovered` | The person got up / left the view |
| `attended` | Somebody has reached the person |
| `withdrawn` | The edge now believes the alert was a false positive |

ERSS adds each to the incident **timeline** and shows a banner to the operator.
**It never cancels a dispatch or closes the incident by itself** — a dispatcher decides
([DECISIONS.md](DECISIONS.md) D-008).

### 3.5 `POST /api/ingest/heartbeat`

Every **30 seconds**, whether or not anything has been detected.

```json
{
  "deviceId": "edge-01",
  "at": "2026-12-01T10:37:00.000+04:00",
  "uptimeSec": 86400,
  "model": { "name": "pose-fall", "version": "1.4.2" },
  "cameras": [
    { "cameraId": "cam-01", "status": "ok", "fps": 14.8, "lastFrameAt": "2026-12-01T10:36:59.900+04:00" }
  ]
}
```

`status` ∈ `ok · degraded · down`. Response `204`. ERSS shows a device as **offline** after
**90 s** without a heartbeat and as **no signal** for a camera that reports `down`.

## 4. Errors

| HTTP | `code` | When | Retry? |
|---|---|---|---|
| 400 | `bad_request` | Unreadable JSON | No — fix it |
| 401 | `unauthorised` | Missing or unknown API key | No |
| 403 | `forbidden` | Key is valid but not allowed for this `deviceId` / `cameraId` | No |
| 404 | `not_found` | Unknown `eventId` (e.g. clip sent before the alert) | Yes, after ~1 s |
| 409 | `conflict` | `eventId` reused with *different* content | No — use a new id |
| 413 | `payload_too_large` | Body over the limit | No — shrink it |
| 415 | `unsupported_media_type` | Wrong `Content-Type` | No |
| 422 | `validation_failed` | A field is missing or malformed (`detail` says which) | No — fix it |
| 429 | `rate_limited` | Too many requests (`Retry-After` seconds given) | Yes, after the delay |
| 5xx | `internal` · `db_unavailable` | ERSS problem | **Yes**, with back-off |

## 5. Retries and offline behaviour (edge side)

- **Alert:** retry on network error, `404`, `429`, `5xx` with exponential back-off
  (1 s, 2 s, 4 s … capped at 30 s) for **up to 10 minutes**. **Persist the alert on disk before
  the first attempt**, so a reboot or a network drop does not lose it.
- **Clip:** the same, for up to **30 minutes**.
- **Same `eventId` every time.** That is what makes retries safe.
- **Late delivery is honest delivery.** Keep the original `fallAt` / `detectedAt`; never
  rewrite them to "now". ERSS records its own `receivedAt` next to them and shows the delay.
- **One event per episode.** Do not raise a new `eventId` every few seconds for the same person
  lying still. Suggested: one event per person per camera, then a cooldown (≥ 60 s) before
  another can be raised for the same camera.
- **Clock:** the edge MUST be synchronised by NTP. If the clock differs from ERSS by more than
  60 s, ERSS orders events by `receivedAt` and records the skew.

## 6. Limits (proposed)

| | Limit |
|---|---|
| Alert JSON | ≤ 1 MB (the snapshot ≤ 200 KB is inside it) |
| Clip | ≤ 25 MB, ≤ 60 s of video |
| Alerts per device | ≤ 10 / minute |
| Heartbeats | 1 per 30 s (≤ 4 / minute accepted) |

## 7. What ERSS keeps

For every event: the alert as received, `receivedAt`, the resulting detection id and incident
reference, the clip file and its checksum, and every follow-up event. The incident's timeline
records that a camera raised it and which camera. Retention is an open question
([QUESTIONS.md](QUESTIONS.md) Q-006).

## 8. Fallback — ERSS reads the edge's existing WebSocket stream

If the edge system cannot be changed to call ERSS, ERSS can run a small **bridge** that opens
a WebSocket **to** the edge's existing endpoint and converts each message into the same
internal call as §3.1–§3.2.

What the edge team would need to supply:

| Need | Why |
|---|---|
| The WebSocket URL, how to authenticate, and how to keep it open (ping/pong) | ERSS holds a long-lived outbound connection |
| One real example of each message type | To write the mapping |
| A **stable unique id** in every message | To make it idempotent |
| A way to fetch the clip: an HTTPS URL in the message, and how to authenticate that request | ERSS downloads the clip and keeps its own copy |
| A way to **catch up** after ERSS was down (`since` cursor or last N events) | A WebSocket has no memory |

**Why it is the fallback, not the plan:** events raised while the bridge is disconnected are
lost unless the edge can replay them; ERSS must store the edge's credentials; and the edge's
clip server must be reachable *from* ERSS. The push design has none of those weaknesses.

## 9. Versioning

- The path stays `/api/ingest/…`; the body carries `schemaVersion`.
- Inside `0.x`, changes are **additive** (new optional fields). Unknown fields are ignored.
- A breaking change bumps the major version and is announced in [CHANGELOG.md](CHANGELOG.md).

## 10. v0.2 — what was built (2026-12-03)

Everything in §3–§9 holds, with these additions and decisions. `schemaVersion` is `"0.2"`;
a v0.1 sender (one `person_down` message, then the clip) still works unchanged.

### 10.1 Two phases on `POST /api/ingest/detections`

| `phase` | Sent when | ERSS does | Answer |
|---|---|---|---|
| `fall` | a person is seen going down (stillness ≈ 0 s) | starts the detection: map flies to the camera, the dashboard shows the device's live preview and counts the stillness from `stillSec` | `202 {status:"holding"}` |
| `person_down` *(default)* | the person has been down and still for `rule.stillThresholdSec` (10 s) | continues: validate → confirm → **alert** → **incident** (≈ 4 s), auto-dispatch | `202 {status:"confirmed"}` |

- Same `eventId` for both. A phase already received (or an earlier one) → `200 {duplicate:true}`.
- `person_down` without a `fall` first is accepted (it starts and confirms at once).
- A `fall` that is never confirmed and never withdrawn is withdrawn by ERSS after **3 minutes**.
- New optional body fields: `people.within2m`, `persons[]` (`trackId`, `bbox`, `stillSec`,
  `state`, `torsoAngle`), `frame {w,h}`, `location {lat,lng,venue,event,hall,booth}`.
  `location` is **informational** — the incident is placed from ERSS's camera registry
  (`data/reference/cameras.js` → `place`), never from the device.

### 10.2 Follow-up events

| `type` | Before confirmation | After the incident exists |
|---|---|---|
| `person_recovered` | **cancels** the detection — no incident ("got up") | timeline line on the incident |
| `withdrawn` | cancels the detection | timeline line |
| `people_down_changed` + `peopleDown` | patients the incident will be created with | raises the incident's patient count (never lowers it) |
| `person_moved`, `attended` | noted on the detection | timeline line |

Answer: `202` with the same shape as `GET …/{eventId}`.

### 10.3 Heartbeat — about once a second, with a preview

`POST /api/ingest/heartbeat` every **1 s** (not 30 s): the dashboard shows the stand camera's
live counters and, while a person is down, its live picture. Offline after **10 s** of silence.

```json
{ "schemaVersion": "0.2", "deviceId": "gitex-edge-01", "uptimeSec": 812,
  "model": { "name": "yolo11s-pose", "version": "onnx-640", "runtime": "onnxruntime-cpu" },
  "cameras": [{ "cameraId": "GITEX-DEC-CAM-01", "status": "ok", "fps": 14.8, "frame": { "w": 1280, "h": 720 },
                "peopleInView": 3, "peopleDown": 1,
                "persons": [{ "trackId": 2, "state": "CONFIRMED_FALL", "down": true, "stillSec": 6.2 }],
                "activeEventId": "gitex-edge-01-GITEX-DEC-CAM-01-20261208T063712Z-a1b2" }],
  "preview": { "cameraId": "GITEX-DEC-CAM-01", "mime": "image/jpeg", "capturedAt": "…", "dataBase64": "…" } }
```

`preview` is optional, ≤ 80 KB decoded (≈ 480 px wide JPEG, quality 60).

### 10.4 Status answer

`GET /api/ingest/detections/{eventId}` → `{ eventId, detectionId, stage, status: "holding"|"confirmed"|"cancelled", incidentRef, clip: { received }, response: { unit, state, etaSec } | null }`
— `response` is the ambulance ERSS sent, so the device's own screen can show it.

### 10.5 Clip upload as built

`PUT …/{eventId}/clip`: `video/mp4`, ≤ 25 MB, must start with an MP4 `ftyp` box, SHA-256
checked when `X-Content-SHA256` is sent. `201 {clipUrl}` · `200` identical clip again ·
`404` event unknown (retry) · `413` too large · `415` not video/mp4 · `422` bad SHA / not MP4.
The console receives a **signed, expiring link** to it (`/api/evidence/clips/…?exp&sig`).

### 10.6 Server settings (ERSS side)

| Variable | Meaning |
|---|---|
| `EDGE_DEVICES` | `deviceId:apiKey` pairs, comma-separated (24+ character keys in production). Empty in development → `gitex-edge-01` / `dev-edge-key` |
| `EVIDENCE_DIR` | where clips and snapshots are kept — outside the release folder in production |
| `EVIDENCE_LINK_HOURS` | how long a signed evidence link lives (default 24) |

nginx: the clip path needs `client_max_body_size 26m` ([DEPLOY.md](../../DEPLOY.md)).

## 11. v0.3 — built for a bad network (2026-12-03)

The device does all the analysis and keeps working with no network at all; the network only
carries what ERSS needs. v0.3 adds what a venue Wi-Fi or a phone hotspot needs. All additive.

### 11.1 Device behaviour (the reference edge node does all of this)

| Rule | Why |
|---|---|
| Every alert, follow-up and clip is written to disk before the first attempt and deleted only when ERSS accepts it. Network failures are retried **forever** (2, 4 … 60 s per message). | An hour without network loses nothing |
| Two lanes on two connections: **urgent** (alerts, follow-ups) and **bulk** (clips). Order is kept inside an event; across events an alert always goes before another event's clip. | A clip crawling up a slow link never delays the next alert |
| Keep-alive HTTPS, reconnecting before a connection the server may have closed (idle > 4 s). | A TLS handshake per message costs seconds on a slow link |
| The uplink is measured from real uploads; snapshot, preview and clip sizes follow it. On a very slow link the `fall` alert goes without a snapshot. | The alert must arrive in a second or two |
| Heartbeat every 1 s while somebody is down, every 5 s otherwise; the preview frame only while somebody is down, plus one small frame a minute to keep the link measured. | ≈ 2–4 MB/h idle instead of ≈ 100 MB/h |
| 404 on a clip or follow-up is retried for 30 min, then parked. Any other 4xx is parked at once (visible and retryable on the device's screen). | Nothing silently disappears |

### 11.2 New fields

| Where | Field | Meaning |
|---|---|---|
| `POST /detections` body | `delivery.queuedSec`, `delivery.attempt` | How long this message waited on the device, on the device's own clock |
| `POST /detections` body | `test: true` | Sent with "Send test alert" on the device — labelled TEST everywhere, run in full |
| `PUT …/clip` header | `X-Clip-Quality: quick \| full` | On a slow link a small quick clip first; the full one replaces it (never the reverse) |
| heartbeat body | `link {uplinkKBps, rttMs, queued, oldestQueuedSec, failed}` | Shown on the dashboard badge ("2 waiting to send") |

### 11.3 What ERSS does with them

- **Late report.** `delivery.queuedSec` > `EDGE_LATE_AFTER_SEC` (default 300): the detection and the incident
  are created and labelled *Late report*, the alert is a warning not a critical, and **automatic dispatch is
  held** — a fall seen minutes ago while offline is a dispatcher's decision, not the AI's.
- **Test alert.** Labelled *TEST* on the alert, the detection, the incident and its complaint; dispatched
  like a real one so the rehearsal shows the ambulance.
- **Quick, then full clip.** The console plays the quick clip at once ("QUICK CLIP · full quality on its
  way") and switches to the full one when it lands.
- **ERSS restarted between the alert and the clip.** The incident's timeline keeps the device's `eventId`;
  a clip, follow-up or status question for an event ERSS no longer has in memory is matched to its incident
  through it, so nothing 404s for ever after a deploy.
- Device offline after **20 s** without a heartbeat (was 10 s).

## 12. v0.4 — how the body moved, demo mode, face blur, stopping an alert (2026-12-04)

All additive; a v0.3 sender works unchanged. `schemaVersion` is `"0.4"`. The same three blocks may
also be sent on each heartbeat camera entry (the device's current settings), plus `calibration`.

### 12.1 New fields on `POST /api/ingest/detections` (and heartbeat `cameras[]`)

```json
"kinematics": {
  "torsoAngleBeforeDeg": 84, "torsoAngleAfterDeg": 18,
  "peakDescentHps": 1.4, "peakAngularDps": 210, "descentMs": 700,
  "thresholds": { "fallDescentHps": 1.2, "slowDescentHps": 0.3, "flatAngleDeg": 55, "standingAngleDeg": 70, "angularDps": 90 }
},
"demo": { "on": true, "source": "screen_detected", "confidence": 0.87, "note": "booth screen" },
"privacy": { "faceBlur": true }
```

| Field | Type | Meaning |
|---|---|---|
| `kinematics.torsoAngleBeforeDeg` / `AfterDeg` | number \| null | Torso angle **from the floor** before and after the fall (90 upright, 0 flat) |
| `kinematics.peakDescentHps` | number \| null | Fastest vertical drop, in **body-heights per second** |
| `kinematics.peakAngularDps` | number \| null | Fastest tipping of the torso, degrees per second |
| `kinematics.descentMs` | number \| null | Upright to the floor, ms (supersedes `posture.descentMs`) |
| `kinematics.thresholds.*` | number \| null | The rule's thresholds: `fallDescentHps` (fall trigger), `slowDescentHps` (sitting-down speed), `flatAngleDeg` (under it the body is horizontal), `standingAngleDeg` (upright from), `angularDps` (tipping trigger) |
| `demo.on` | boolean | **Demo mode**: the fall is played on a screen in front of the camera |
| `demo.source` | `manual` \| `screen_detected` | Switched on by the operator, or the device recognised a screen |
| `demo.confidence`, `demo.note` | number 0–1, string ≤ 200 | Optional |
| `privacy.faceBlur` | boolean | Faces are blurred on the device before any picture leaves it |
| heartbeat only: `calibration` | object | `cameraHeightM`, `stillThresholdSec`, `stillnessPx`, `tiltDeg` — shown as "Site calibration" |

Every field is optional and nullable; a missing threshold falls back to the values above.

### 12.2 What ERSS does with them

- **Reasoning rows.** Each measured value becomes an evidence row with the threshold and why it
  matters, e.g. *Torso angle 84° → 18° from the floor — upright is 70–90°; under 55° the body is
  horizontal, so the person is lying, not sitting* and *Vertical drop 1.4 body-heights/s — fall
  trigger 1.2; sitting down is about 0.3 over 2–3 s, so this was an uncontrolled drop*; likewise
  tipping speed and descent time. The verdict's "ruled out" answers (sat or knelt down, sudden
  descent) are computed from the same numbers (`server/services/edgeReasoning.js`).
- **Demo mode** runs like `test: true` (the full response, so the room sees the ambulance) and is
  labelled everywhere a person reads it: `DEMO MODE · ` in front of the alert title, verdict and
  complaint, a banner on the detection panel and the incident, an evidence row.
- **Face blur** adds the evidence row *Faces blurred on the device*.

### 12.3 Stopping an alert, and `withdrawn` after confirmation

- The console has **Stop alert — not a real incident** (capability `incident.close`: dispatcher,
  duty officer, admin) with a reason: *Person is fine · Not a fall · Demo or test · Duplicate*.
  Before the incident exists the detection ends; after, the incident is closed (`false_alarm`, or
  `duplicate`) and every ambulance still on its way is stood down; a crew already on scene is
  cleared. Every stop writes an incident timeline row (who, role, when, reason), an alert-feed
  entry and an audit entry.
- **Change to §3.4 / §10.2 (supersedes D-008 for the booth):** a `withdrawn` event received
  **after** confirmation now stands the response down the same way — the timeline says
  *Stopped from the edge device*. A crew already taking a patient to hospital is never stopped;
  the withdrawal is then only written on the timeline.
- `GET …/{eventId}` → `status` may now also be `"stopped"`.
