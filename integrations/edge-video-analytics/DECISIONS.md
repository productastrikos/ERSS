# Decisions

A short log of what has been decided and **why**, so nobody has to re-argue it.

- **Proposed** — written by one side, not yet accepted by the other.
- **Agreed** — both teams accept it. From then on it changes only by a *new* decision that
  supersedes it.
- **Superseded** — replaced by a later decision (link it).

To agree: reply in [QUESTIONS.md](QUESTIONS.md) or in the pull request, then change the status
and add the date. **Nothing is Agreed yet — this is the first draft.**

| ID | Decision | Status |
|---|---|---|
| D-001 | **The edge pushes to ERSS.** ERSS does not poll the edge and the dashboard never talks to it directly | Proposed |
| D-002 | **Two messages:** the alert first, the clip second | Proposed |
| D-003 | **Place comes from ERSS's camera registry**, not from the edge's payload | Proposed |
| D-004 | **ERSS keeps its own copy of the clip** in an evidence archive outside the release folder | Proposed |
| D-005 | **The dashboard fetches clips through short-lived signed links** | Proposed |
| D-006 | **ERSS applies a default incident kind and priority** for `person_down` | Proposed |
| D-007 | **The 10 s of stillness is decided on the edge**; ERSS does not count it again | Proposed |
| D-008 | **A camera message never cancels or closes an incident** or a dispatch | Proposed |
| D-009 | **Heartbeat every 30 s;** a device is offline after 90 s of silence | Proposed |
| D-010 | **Per-device API key over TLS** for v0.1; HMAC signatures or mutual TLS later if needed | Proposed |
| D-011 | **The WebSocket bridge is the fallback**, used only if the edge cannot push | Proposed |
| D-012 | **Rehearsal events carry `"test": true`** and are tagged and removable | Proposed |

---

### D-001 · The edge pushes to ERSS
**Why.** The incident must exist in ERSS's database to be triaged, dispatched, timed and audited.
A dashboard reading the edge directly would have no incident, would need the edge's credentials
in a browser, and would be subject to cross-origin rules. Polling the edge needs an inbound path
into the venue network. Pushing needs only outbound HTTPS.
**Consequence.** ERSS builds an ingest endpoint; the edge learns to call it.

### D-002 · Alert first, clip second
**Why.** The alert is kilobytes and arrives in a fraction of a second; the clip is megabytes and
takes seconds to cut and upload. The operator should not wait for video to start acting, and a
failed upload must not lose the incident.
**Consequence.** Two calls tied by one `eventId`; the dashboard shows the snapshot first, then
the clip.

### D-003 · Place comes from the registry
**Why.** A tampered, stale or misconfigured edge must not be able to send an ambulance to an
arbitrary address. ERSS also knows things the edge does not: the building, the floor, the
nearest AED, the ambulance bay, who the venue's security is.
**Consequence.** ERSS registers every camera ([07](07-EDGE-SYSTEM-PROFILE.md) §E); the edge
sends only `cameraId`.

### D-004 · ERSS keeps its own copy
**Why.** Evidence must outlive the edge's rolling buffer and the edge device itself. The archive
lives outside the application folder because ERSS releases replace that folder.
**Consequence.** Retention and access rules are ERSS's to enforce (Q-006).

### D-005 · Signed, short-lived clip links
**Why.** A browser's video element cannot send an authorization header, and a public URL would
expose evidence. A signed link that expires in about 15 minutes solves both.

### D-006 · Default kind and priority
**Why.** The camera knows *that* someone is down, not *why*.
**Proposed default:** kind `medical_general`, priority `P1`, one patient, source `sensor`. An
unresponsive person is treated as life-threatening until a human or the triage engine says
otherwise. *ERSS may add a dedicated "unresponsive person" kind later.*

### D-007 · Stillness is decided on the edge
**Why.** Only the edge sees the frames. Re-counting in ERSS would add 10 s of delay for no gain.
**Consequence.** The edge's rule must be defensible (Q-007), and `stillSec` is reported so ERSS
can show it.

### D-008 · A camera never cancels a dispatch
**Why.** A model that wrongly believes a person has recovered must not be able to stand down an
ambulance. Recovery is information for a human.

### D-009 · Heartbeat
**Why.** In a control room, *no alerts* and *the system is down* look the same unless the system
says it is alive. Same philosophy as showing *"no signal"* instead of a black box.

### D-010 · API key for v0.1
**Why.** Simple, rotatable, and sufficient for a demonstration over TLS. The payload does not
change if signatures are added later.

### D-011 · Bridge as fallback
**Why.** It lets work proceed if the edge cannot change, but it loses events while disconnected
and needs the edge's credentials in ERSS ([contract §8](02-INTEGRATION-CONTRACT.md)).

### D-012 · Test flag
**Why.** Rehearsals must not distort the response-time analytics that ERSS exists to measure.
