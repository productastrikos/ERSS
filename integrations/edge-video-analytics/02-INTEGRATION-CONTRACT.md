# 02 · Integration contract — v0.1 (DRAFT)

> **Proposed, not implemented.** Nothing below exists on the ERSS server yet. Every endpoint,
> field and limit is open for change until it is marked *Agreed* in
> [DECISIONS.md](DECISIONS.md). Put objections in [QUESTIONS.md](QUESTIONS.md).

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
