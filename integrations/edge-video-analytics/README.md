# ERSS ⇄ Edge Video Analytics — Integration Pack

> **Status: v0.3 — implemented on the ERSS side (branch `feature/ai-call-taker-and-foresight`).**
> The endpoints in [02-INTEGRATION-CONTRACT.md](02-INTEGRATION-CONTRACT.md) now exist on the
> ERSS server, with the v0.2 additions in its §10 (a `fall` phase before `person_down`, a 1 Hz
> heartbeat with a preview frame, `people_down_changed`). For GITEX GLOBAL 2026 (8–11 Dec,
> Dubai Exhibition Centre) the edge device is a **laptop at the stand** running its own fall
> detection — see [CHANGELOG.md](CHANGELOG.md). A deployed edge box can follow the same contract.

## What this is about

An **edge device** runs video analytics on a camera feed and detects a **person who has
fallen and is not moving**. When someone falls and stays still for more than **10 seconds**,
that must become an **incident on the ERSS command-centre dashboard**, together with a
**short video clip of what the camera saw** as proof.

```mermaid
flowchart LR
    CAM[CCTV camera] --> EDGE["Edge device<br/>fall detection<br/>(hosted separately)"]
    EDGE -- "1 alert (JSON)<br/>2 clip (MP4)<br/>HTTPS, outbound only" --> API["ERSS backend<br/>/api/ingest/..."]
    API --> ENG["Detection engine<br/>alert + incident<br/>+ dispatch recommendation"]
    ENG --> DASH["ERSS dashboard<br/>pop-up, map, incident,<br/>evidence clip"]
```

Two systems, two owners:

| | **ERSS** (this repository) | **Edge video analytics** |
|---|---|---|
| Does | Decides what an incident is, who to dispatch, shows the operator everything | Watches the camera, decides *"a person is down and still"*, cuts the evidence clip |
| Owns | Incident, dispatch, dashboard, the evidence archive | Camera, detection model, the decision that 10 s of stillness has passed |
| Does **not** own | The detection model | Anything about dispatch or what the incident is called |

## Read in this order

| # | Document | Read it if you want to know… |
|---|---|---|
| 1 | [`01-ERSS-OVERVIEW.md`](01-ERSS-OVERVIEW.md) | How ERSS works, what an incident is, what the operator sees |
| 2 | [`02-INTEGRATION-CONTRACT.md`](02-INTEGRATION-CONTRACT.md) | **The proposed API** — endpoints, fields, errors, retries |
| 3 | [`03-CLIP-AND-SNAPSHOT-REQUIREMENTS.md`](03-CLIP-AND-SNAPSHOT-REQUIREMENTS.md) | What the video clip must look like so a browser can play it |
| 4 | [`04-SEQUENCE-AND-TIMING.md`](04-SEQUENCE-AND-TIMING.md) | Step-by-step flow and the latency we are aiming for in a live demo |
| 5 | [`05-SECURITY-AND-NETWORK.md`](05-SECURITY-AND-NETWORK.md) | Authentication, network direction, privacy, retention |
| 6 | [`06-TESTING-AND-GO-LIVE.md`](06-TESTING-AND-GO-LIVE.md) | How we test together and the checklist before a live demo |
| 7 | [`07-EDGE-SYSTEM-PROFILE.md`](07-EDGE-SYSTEM-PROFILE.md) | **Edge team: please fill this in** — it tells us how your system works today |

## Where the two teams talk

| File | Use it for |
|---|---|
| [`QUESTIONS.md`](QUESTIONS.md) | Open questions in either direction. Add a row; answer in the same row. |
| [`DECISIONS.md`](DECISIONS.md) | Things we have agreed. Once a decision is *Agreed* it changes only by a new decision. |
| [`CHANGELOG.md`](CHANGELOG.md) | Every change to the contract, with a version number. |

**How to propose a change:** open a pull request against this folder (or a GitHub issue, if
you have no write access) and add a line to `CHANGELOG.md`. Questions are cheap — please ask
early.

## Machine-readable parts

| Path | What |
|---|---|
| [`schemas/detection-event.schema.json`](schemas/detection-event.schema.json) | JSON Schema for the alert the edge sends |
| [`examples/person-down-event.json`](examples/person-down-event.json) | A complete example alert |
| [`examples/curl-examples.md`](examples/curl-examples.md) | The calls as `curl` commands |
| [`examples/reference_sender.py`](examples/reference_sender.py) | A small reference sender (Python, standard library only) |

## The 30-second summary of the proposal

1. **The edge pushes to ERSS** — ERSS does not poll the edge, and the dashboard never talks
   to the edge directly. The incident has to live in the ERSS database to be dispatched.
2. **Two messages, not one.** The alert goes the moment 10 s of stillness is reached (so the
   operator is not kept waiting for video encoding); the clip follows a few seconds later and
   attaches itself to the same incident.
3. **Place is configured in ERSS, not sent by the edge.** ERSS keeps a registry of devices and
   cameras (where each one is, which floor, which venue), so a misconfigured edge cannot
   dispatch an ambulance to the wrong address.
4. **Every message has an `eventId`**, so a retry can never raise the same incident twice.
5. **Outbound-only from the edge.** The venue network needs no inbound port.
6. **A fallback exists** if the edge cannot be changed: ERSS can subscribe to the edge's
   existing WebSocket stream instead (see §8 of the contract). It is less robust, which is why
   it is the fallback.

## Conventions used in these documents

- **MUST / SHOULD / MAY** are meant in the RFC 2119 sense.
- Times are **ISO 8601 with an offset** (e.g. `2026-12-01T10:37:12.400+04:00`). Dubai is UTC+4.
- Durations are **seconds**, as numbers.
- `<PLACEHOLDER>` means "to be supplied"; no real secret appears anywhere in this repository.
