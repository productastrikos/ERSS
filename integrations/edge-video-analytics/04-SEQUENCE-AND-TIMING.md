# 04 · Sequence and timing

## 1. The flow, step by step

```mermaid
sequenceDiagram
    autonumber
    participant P as Person
    participant E as Edge device
    participant A as ERSS API
    participant G as ERSS engines
    participant D as Dashboard (operators)

    P->>E: falls (camera sees it) — fallAt
    Note over E: keeps watching.<br/>No movement for 10 s ⇒ trigger (detectedAt)
    E->>A: POST /api/ingest/detections  (alert + snapshot)
    A-->>E: 202 Accepted  { detectionId }
    A->>G: start detection (stillness already proven by the edge)
    G->>D: pop-up + detection panel + new incident (live, over the socket)
    Note over D: Operator sees the alert, the snapshot<br/>and a dispatch recommendation
    E->>E: cut clip from the ring buffer, make it browser-friendly
    E->>A: PUT /api/ingest/detections/{eventId}/clip  (MP4)
    A-->>E: 201 Created
    A->>D: detection updated — the clip is now playable
    loop while the person is on camera (optional)
        E->>A: POST …/events  (person_moved / person_recovered / attended)
        A->>D: banner + timeline entry
    end
    loop every 30 s
        E->>A: POST /api/ingest/heartbeat
    end
```

1. The person falls; the camera sees it. The moment they reach the floor is `fallAt`.
2. The edge keeps watching. If the person stays still for the threshold (10 s) the edge sets
   `detectedAt` and acts. If they get up, **nothing is sent**.
3. The **alert** is sent immediately — small, fast, with a snapshot.
4. ERSS answers `202` and starts its detection pipeline. Because the edge has already proven the
   stillness, ERSS does not wait again.
5. The operator's screen shows the pop-up, the evidence, the incident and a dispatch
   recommendation.
6. While this happens the edge cuts the **clip**, makes sure it is H.264, and uploads it.
7. ERSS stores it and tells every open dashboard; the panel switches from the snapshot to the
   playable clip.
8. Optionally the edge reports follow-up facts (the person moved, got up, someone reached
   them).

## 2. Timing budget for a live demonstration

*All figures are **targets** to design against, not measurements. The first end-to-end test
([06-TESTING-AND-GO-LIVE.md](06-TESTING-AND-GO-LIVE.md)) replaces them with real numbers.*

| Moment | Time | Who | Target |
|---|---|---|---|
| Person reaches the floor | **t₀** | — | — |
| Stillness threshold met, alert sent | **t₀ + 10.0 s** | Edge | Send within **0.5 s** of the threshold |
| Alert received by ERSS | t₀ + ~10.5 s | Network | One HTTPS round trip |
| Pop-up, incident and recommendation on screen | **t₀ + ~11.5 s** | ERSS | ≤ **1.5 s** after receipt |
| Clip cut and made browser-friendly | t₀ + ~12–13 s | Edge | ≤ 2 s (stream copy) · ≤ 4 s (hardware encode) |
| Clip uploaded and playable on the dashboard | **t₀ + ~15 s** | Edge + ERSS | ≤ 5 s for a 3 MB clip on a 10 Mbit/s uplink |

What dominates: the **10 s of stillness**, which is the point of the rule. Everything else
should add up to **about one to two seconds before an operator sees it**, and **about five more
before the video plays**.

**What would break the budget**

| Cause | Effect | Remedy |
|---|---|---|
| Waiting for the clip before sending the alert | +3–6 s | Send the alert first (this contract) |
| Software-encoding a long clip on the CPU | +5–15 s | Stream-copy from the ring buffer, or hardware encode |
| Clip larger than ~5 MB | +3 s per extra 4 MB at 10 Mbit/s | 720p, CRF ≈ 23, 20 s |
| TLS handshake on every call | +0.2–0.5 s | Keep the HTTPS connection open (keep-alive) |
| Edge clock wrong | Misleading times in the timeline | NTP |

## 3. Why the alert and the clip are separate

An ambulance recommendation should not wait for video encoding. The alert is a few kilobytes and
arrives in a fraction of a second; the clip is megabytes and takes seconds. Separating them
lets the operator start acting on the alert while the proof is still on its way — and if the
clip upload fails, the incident **still exists**. The dashboard then shows the snapshot and, for
the video, *"no signal"* — never a blank box.
