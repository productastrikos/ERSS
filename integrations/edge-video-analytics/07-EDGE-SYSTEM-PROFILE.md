# 07 · Edge system profile

> **Edge team: please complete this page** (edit it in a pull request, or send the content to
> the ERSS team). It is the mirror of [01-ERSS-OVERVIEW.md](01-ERSS-OVERVIEW.md): that page
> explains ERSS to you, this one explains your system to us.
>
> **Do not put passwords, API keys, tokens, IP addresses or personal contact details here.**
> This repository may be public. Anything secret goes through a secure channel.

## A. The system in one paragraph

*(What it is, what it detects today, where it runs, who uses it.)*

> _To be completed by the edge team._

## B. The hardware, as reported to us

| | As reported |
|---|---|
| Platform | ASUS NUC 16 "Panther Lake" mini-PC |
| CPU | Intel Core Ultra X7 358H — 16 cores / 16 threads |
| Memory | 32 GB LPDDR5 (soldered) |
| Storage | 1 TB NVMe |
| Graphics / AI | Integrated Intel Arc (Xe) GPU **and** an Intel NPU ("AI Boost") — no discrete GPU |
| OS | Ubuntu 24.04 LTS |
| Network | Two 1 GbE ports (one in use) |
| Software | Docker Compose, about ten containers |

*Please correct anything that is wrong. In particular, see Q-005 in [QUESTIONS.md](QUESTIONS.md)
about the device's name.*

## C. The existing WebSocket stream

ERSS currently receives events from the edge system over a WebSocket. We need to understand
it exactly, to learn from it and — only if the edge cannot push — to build the fallback bridge
([contract §8](02-INTEGRATION-CONTRACT.md)).

| Question | Answer |
|---|---|
| Endpoint path (host omitted) | |
| Plain WebSocket, or Socket.IO / another protocol? | |
| How does a client authenticate? *(the method, not the secret)* | |
| Is there a ping/pong or heartbeat? Interval? | |
| What happens to events while nobody is connected? Lost, or replayable (`since` cursor)? | |
| Message types the stream carries | |
| Is there a stable unique id in every event message? | |

**One real example of every message type, with real field names** (replace any secret or
personal value by `<REDACTED>`):

```json
{ "paste": "one example per message type here" }
```

## D. Detection

| Question | Answer |
|---|---|
| Model / approach (pose estimation, bounding-box aspect ratio, …) and its version | |
| Runs on: CPU / iGPU / NPU? Frames per second achieved | |
| How exactly is **"not moving for 10 s"** measured? What counts as movement? | |
| What **resets** the timer (a limb twitching, a bystander standing over them)? | |
| How are **sitting, kneeling, bending, lying on a bench, children playing** told apart from a fall? | |
| Known false-positive and false-negative situations | |
| Measured precision / recall, if available | |
| Can the 10 s be changed by configuration? | |
| Is the person's bounding box / pose available for an annotated snapshot? | |

## E. Cameras — what ERSS needs in its registry

ERSS needs one row per camera so that an alert says *where*, not just *which camera*
([contract §3.1](02-INTEGRATION-CONTRACT.md), D-003). **Coordinates may be approximate for a
demonstration; floor and room matter.**

| `cameraId` | Display name | Venue kind *(indoor / park / thermal / road)* | Building and floor | Room or area | Latitude, longitude | Points towards *(° compass)* | Field of view *(°)* | Range *(m)* | Owner / agency |
|---|---|---|---|---|---|---|---|---|---|
| | | | | | | | | | |

Is any camera **private** (a home, a clinic) and therefore never to be opened at will on the
map, only inside the detection it raised?

## F. The clip pipeline

| Question | Answer |
|---|---|
| Camera stream: protocol (RTSP / USB / other), codec, resolution, fps | |
| Is there already an always-on buffer? How many seconds? | |
| Is the Quick Sync / VAAPI hardware encoder available in the container? | |
| Which tool produces the clip (ffmpeg, OpenCV, GStreamer)? | |
| Measured time to produce a 20 s H.264 clip | |
| Where are clips stored on the edge and for how long? | |

## G. Network and operations

| Question | Answer |
|---|---|
| Can the edge make **outbound HTTPS to port 8443** of the ERSS backend host? Through a proxy? | |
| Is the clock synchronised by NTP? | |
| Can the edge persist a queue on disk and retry after a reboot? | |
| How is the edge system updated and restarted? | |
| Is there a staging instance we can use for rehearsals? | |
| Who is on call during the demonstration? *(role or team name — not a personal number)* | |
| Where are the edge logs, and can a request be traced by `X-Request-Id`? | |

## H. What the edge team needs from ERSS

*(Anything you need us to provide, decide or explain — add it here or in
[QUESTIONS.md](QUESTIONS.md).)*

> _To be completed by the edge team._
