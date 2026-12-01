# Open questions

The shared inbox for both teams. **Add a row to ask; answer in the same row** and change the
status. When an answer settles something, record it in [DECISIONS.md](DECISIONS.md) and link it
here.

- **From → To:** `ERSS → Edge`, `Edge → ERSS`, or `Both`.
- **Status:** `Open` · `Answered` · `Parked`.
- Keep answers factual and short. **No secrets, IP addresses or personal contact details.**

| ID | From → To | Question | Blocks | Status | Answer / link |
|---|---|---|---|---|---|
| Q-001 | ERSS → Edge | Please paste **one real example of every message** the existing `/app` WebSocket stream sends, with the endpoint path, the authentication method and whether events can be replayed after a disconnect (see [07](07-EDGE-SYSTEM-PROFILE.md) §C). | Mapping the fallback bridge; checking the contract's field names against what you already have | Open | |
| Q-002 | ERSS → Edge | How is a clip produced today (tool, codec, pixel format)? Is there an always-on ring buffer, and is hardware H.264 encoding available in the container? | Clip format ([03](03-CLIP-AND-SNAPSHOT-REQUIREMENTS.md)); the timing budget ([04](04-SEQUENCE-AND-TIMING.md)) | Open | |
| Q-003 | ERSS → Edge | Can the edge make **outbound HTTPS to port 8443** of the ERSS backend host from the venue network (proxy? firewall?) | The whole push design | Open | |
| Q-004 | ERSS → Edge | Which **cameras** will be live at the demonstration, and where exactly is each one (building, floor, room, approximate coordinates, direction)? Fill [07](07-EDGE-SYSTEM-PROFILE.md) §E. | ERSS camera registry | Open | |
| Q-005 | ERSS → Edge | The hardware report we received describes an **ASUS NUC 16 (Panther Lake)**; the device was also described to us as a Dell. Which name should we use in the demonstration and the documents? | Wording only | Open | |
| Q-006 | Both | **Retention and access** for evidence clips: how long does ERSS keep them, who may play them, and must the edge delete its copy once ERSS confirms receipt? | [05](05-SECURITY-AND-NETWORK.md) §5 | Open | |
| Q-007 | ERSS → Edge | How is "no movement for 10 s" measured, what resets it, and how are sitting / kneeling / bending / lying on a bench ruled out? Measured false-positive rate? | Confidence in a live demonstration | Open | |
| Q-008 | Both | **Late delivery:** if the network was down and an alert arrives minutes late, should ERSS still pop it up as a live alert (with a "delivered N min late" banner), or only record it? | Proposed: pop up, with the banner | Open | |
| Q-009 | Both | Is there a **staging** ERSS host for rehearsals, or do we use the production host with `"test": true` events? | [06](06-TESTING-AND-GO-LIVE.md) Stage 1 | Open | |
| Q-010 | Both | Which **venue** is the live demonstration in, and is it one of the venues ERSS already models (a mall, a plaza, a home)? That decides the response procedure the operator sees. | Place and procedure | Open | |
| Q-011 | ERSS → Edge | Will the existing `/app` WebSocket stream keep running next to the new push, or be retired for ERSS? (We do not want the same fall to arrive twice.) | Avoiding duplicate incidents | Open | |
| Q-012 | Edge → ERSS | *(Edge team: add your questions here.)* | | Open | |
