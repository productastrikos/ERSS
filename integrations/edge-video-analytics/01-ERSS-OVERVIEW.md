# 01 · How ERSS works

*For the edge team. You do not need to understand all of ERSS — this page explains the parts
your messages will touch.*

## 1. What ERSS is

**ERSS (Emergency Response Support System)** is the decision and interoperability layer for
Dubai's ambulance service. A **command-centre console** (a web dashboard) shows every live
incident, every ambulance, and recommends — with its reasoning — which unit to send. Phone
apps exist for citizens (SOS), ambulance crews, hospitals and partner agencies (Civil Defence,
Police).

An incident can start in several ways: a phone call, a citizen's SOS, a hospital transfer… or
**a sensor**. A camera that sees someone collapse is a *sensor source* — and the point of this
integration is that the incident is raised **before anybody dials**.

## 2. Components

```mermaid
flowchart TB
    subgraph Clients
        CON["Command console<br/>(web SPA)"]
        PH["Phone apps<br/>citizen · crew · hospital · agency"]
    end
    subgraph "ERSS backend — one Node process, one public port"
        REST["REST API  /api/…"]
        WS["Socket.IO  /socket.io  (live fan-out)"]
        ENG["Engines<br/>detection · triage · dispatch · ETA"]
        DB[("PostgreSQL + PostGIS")]
    end
    EDGE["Edge video analytics<br/>(this integration)"]
    EDGE -- "HTTPS (new, proposed)" --> REST
    CON <--> REST
    CON <-- live events --> WS
    PH <--> REST
    PH <-- live events --> WS
    REST --> ENG --> DB
    ENG --> WS
```

| Fact | Value |
|---|---|
| Backend | Node.js, **Express 5** (REST) + **Socket.IO 4** (live updates) on **one** HTTP server and **one** port |
| Database | PostgreSQL with PostGIS |
| Frontend | React single-page app (console + phone surfaces) |
| Public hosts | Frontend `erss.astrikos.xyz:8443`, backend `erss-api.astrikos.xyz:8443` (TLS, behind nginx; the backend host is DNS-only in Cloudflare so WebSockets and large bodies pass straight through) |
| Wire format | JSON; errors always `{ "error": { "code", "message", "detail?" } }` with a real HTTP status |
| Validation | Every request body is validated; a bad body is **422** with per-field detail |
| Time | Everything on the wire is ISO 8601 with offset; the operators work in **GST (UTC+4)** |

> **Rule that shapes this integration:** *writes go over REST, fan-out goes over the socket.*
> A client cannot create an incident by sending a socket message. That is why the edge calls a
> REST endpoint rather than connecting a WebSocket into ERSS.

## 3. An incident

An incident is the unit of work. It has a **kind**, a **priority**, a **place**, a **state**, a
**source** and a **timeline** of everything that happened.

**Priority:** `P1` (life-threatening) … `P4`.

**State machine:**

```mermaid
stateDiagram-v2
    [*] --> reported
    reported --> triaged
    triaged --> dispatched
    dispatched --> responding
    responding --> on_scene
    on_scene --> transporting
    transporting --> at_hospital
    on_scene --> resolved_on_scene
    at_hospital --> closed
    resolved_on_scene --> closed
    reported --> cancelled
    triaged --> non_emergency
```

**Source:** one of `call_998 · call_999 · call_997 · call_996 · app_sos · aed_activation ·
cad_feed · sensor · field_unit · transfer`. **An edge detection is `sensor`.** Everything after
creation — triage, the dispatch recommendation, the queue, the crew's app — is the same path a
phone call takes. Nothing downstream knows or cares that a camera raised it; what *is* recorded
is *when the camera saw it*, so the time saved against a phone call can be measured afterwards.

**Kinds** (what the ambulance must be able to do): `cardiac_arrest, cardiac, stroke,
respiratory, rta, trauma_fall, workplace_injury, heat_illness, obstetric, paediatric,
drowning, psychiatric, medical_general, fire_related, mass_casualty, non_emergency`.

> **The edge does not choose the kind or the priority.** It cannot know whether a person who
> fell is having a cardiac event or has slipped. ERSS applies a default for "person down"
> (proposed in [DECISIONS.md](DECISIONS.md), D-006) and a human or the triage engine refines it.

## 4. How ERSS already handles a camera detection

ERSS already contains a **camera-detection engine** and a **person-down procedure** — today they
run on *recorded* clips for demonstrations. This integration replaces the recording with a real
device. The engine moves a detection through visible stages, each announced live to every
console:

| Stage | Meaning | In the live integration |
|---|---|---|
| 1 · `sensor` | The raw analytics frame, as the camera reported it | Supplied by the edge (your alert) |
| · `still` | *(person down only)* the person has not moved for N seconds — what separates a collapse from someone kneeling or tying a shoe | **Done by the edge.** Your alert only arrives *after* the stillness threshold is met |
| 2 · `validate` | Other sources that corroborate it (people-counting, security control, call queue) | ERSS |
| 3 · `confirm` | The verdict, its confidence, and the alternatives that were ruled out | ERSS, using your `confidence` and `evidence` |
| 4 · `alert` | An alert that interrupts the room (pop-up, spoken line) | ERSS |
| 5 · `incident` | `incident.create` with `source = sensor` | ERSS |

For a real event ERSS will compress stages 2–5 to about a second, because the real 10 seconds of
waiting has already happened on your side.

## 5. What the operator sees when your alert arrives

1. A **critical pop-up** with a spoken line: *"Person collapsed detected by camera at <place>.
   No call has been received."*
2. The **detection panel** opens: stage progress, the **evidence rows**, the **verdict** with its
   confidence, and the **camera feed** — your clip.
3. A new **incident** in the queue, with a **dispatch recommendation** (nearest suitable
   ambulance, with its reasoning) ready to approve.
4. The camera's **marker and view cone on the map**, and the venue's own steps — for a mall: *alert
   mall security with the nearest AED, hold the service lift, open the ambulance bay*.
5. The **same detection is shown in two places**: the live-operations screen and the incident
   detail, so the clip is one click from the incident.

Because this is a control room, **a missing feed must say it is missing**. If a clip cannot be
played the panel shows the camera id and the words *"no signal"* — never a black rectangle that
looks like a working camera pointed at a dark room. The same philosophy is behind the
**heartbeat** in the contract: an edge that goes silent must be *visible* as silent.

## 6. Live events the console receives (for your information)

You do not subscribe to these; they explain what your message causes.

| Event | Meaning |
|---|---|
| `detection:stage` | A detection moved to its next stage (carries the whole detection, including camera and clip link) |
| `alert:new` | An operational alert (the pop-up) |
| `incident:new` / `incident:update` | The incident, created and then changing |
| `feed:item` | One line in the live feed of ambulance stages |

A console that reconnects **re-reads state over REST** rather than replaying missed events —
"REST is the floor, the socket is enrichment". The clip link therefore has to be fetchable
independently of the socket.

## 7. Places, cameras and buildings

ERSS keeps a **camera registry**: for each camera an id, a name, the venue kind (indoor / park /
thermal / road), latitude / longitude, the direction it points (bearing), field of view, the
building and floor, and a room. That is what lets ERSS say *"City Centre Mirdif, Level 1
concourse"* instead of *"camera 14"*, and send a crew to the right gate.

> **Consequence for the edge:** you send **which camera** (`cameraId`), not **where** it is.
> ERSS maps the camera to a place. See D-003 in [DECISIONS.md](DECISIONS.md) and the table of
> what ERSS needs per camera in [07-EDGE-SYSTEM-PROFILE.md](07-EDGE-SYSTEM-PROFILE.md).

## 8. Authentication in ERSS today

People sign in with a username and password and get a signed session token. A **device** is not
a person, so the edge will use a **per-device API key** instead — see
[05-SECURITY-AND-NETWORK.md](05-SECURITY-AND-NETWORK.md).

## 9. Where to read more (in this repository)

| Topic | File |
|---|---|
| Architecture | [`docs/02-ARCHITECTURE.md`](../../docs/02-ARCHITECTURE.md) |
| Full API and socket contract | [`docs/04-API-AND-SOCKET-CONTRACT.md`](../../docs/04-API-AND-SOCKET-CONTRACT.md) |
| Incident lifecycle and domain model | [`docs/03-DOMAIN-MODEL.md`](../../docs/03-DOMAIN-MODEL.md) |
| Person-down demonstration use cases | [`docs/16-DEMO-USE-CASES.md`](../../docs/16-DEMO-USE-CASES.md) |
| Camera detection engine (source) | [`server/engines/detection.js`](../../server/engines/detection.js) |
| Camera registry (source) | [`server/data/reference/cameras.js`](../../server/data/reference/cameras.js) |
