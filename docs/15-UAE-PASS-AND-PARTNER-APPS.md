# 15 · UAE PASS, the partner apps and major incidents

Three additions to the trial build, and the decisions behind them.

---

## 1 · UAE PASS

### What it is

UAE PASS is the UAE's national digital identity and digital signature platform. A person proves
who they are once, on their phone, and uses that identity for government and private services,
so a service provider no longer has to run its own password store or verify anyone itself.

Technically it is an OAuth 2.0 / OpenID Connect provider, so integrating it is a standard
authorization-code flow. The account levels matter for what we can trust:

| Level | What is verified | What ERSS does |
|---|---|---|
| SOP1 Basic | Email and mobile only. Identity not verified. | Allowed only if already linked to an ERSS account. Never onboarded. |
| SOP2 Advanced | Email, mobile and Emirates ID | Trusted identity |
| SOP3 Qualified | Email, mobile and Emirates ID, by biometrics | Trusted identity |

Source: [docs.uaepass.ae](https://docs.uaepass.ae/overview), read 2026-11-06.

### What was built

| | |
|---|---|
| Sign-in button | On both login screens, above the password form, with UAE PASS's wording and official logo |
| Flow | `GET /api/auth/uaepass/start` → UAE PASS → `/callback` → one-time ticket → session. `server/routes/uaepass.js` |
| Integration | `server/integrations/uaepass.js`: authorize, token, userinfo, logout URLs, staging and production |
| Linking | `server/services/uaepass.js`: by UUID, then Emirates ID, never by email or mobile |
| Single sign-out | A session started with UAE PASS ends the UAE PASS session too, as the guide requires |
| Demo mode | `UAEPASS_MODE=demo` (the default): a dialog that says it is a simulation, contacts nobody and collects nothing |

### Who may get in

UAE PASS answers **who someone is**, never what they may do. Roles remain ERSS's own records:

1. Match on the UAE PASS `uuid`, then the Emirates ID (stored only as a salted hash and the last
   three digits). The guide forbids matching on email or mobile, since those can change.
2. A staff account must already exist and be linked. A stranger with a valid UAE PASS account
   does not become a dispatcher.
3. A member of the public with a verified account (SOP2 or SOP3) is onboarded as a citizen on
   first sign-in. The design system forbids a separate registration form.

### Modes

```
UAEPASS_MODE=demo         # default: no connection to UAE PASS, simulated and labelled
UAEPASS_MODE=staging      # the real flow on staging; empty credentials use the public sandbox client
UAEPASS_MODE=production   # the real flow; needs the entity's own client id and secret
UAEPASS_MODE=off          # no button
```

For any real deployment also set `UAEPASS_REDIRECT_URI` (the public address of
`/api/auth/uaepass/callback`, registered with UAE PASS) and `UAEPASS_POST_LOGOUT_URI`.

### What was verified, and what was not

Checked against the live UAE PASS **staging** service on 2026-11-06, with the guide's published
sandbox client: `/idshub/authorize` accepts it with a localhost callback and redirects to the
login page, and `/idshub/token` validates the credentials (`invalid_client` on a wrong secret) and
then the code (`invalid_grant` on a bogus one), with a form-encoded body.

**Not yet done end to end:** a full sign-in by a real person. That needs a staging UAE PASS user
on a phone with the staging app. The steps after the token are covered by tests with the responses
the guide documents (`server/test/uaepass.test.js`), not by a live exchange.

### Before production: what DCAS has to do

1. **Onboard with UAE PASS as a service provider.** Four phases: initiation, development,
   assessment, go-live. This is what issues the entity's own client id and secret. The sandbox
   client works on staging only.
2. **Ask UAE PASS's approval for the password fallback.** The UAE Design System says UAE PASS must
   be the primary option, and any other method must be approved. We keep passwords because a
   control room must keep working if the national service is unreachable. That is a case to make
   to them, not a decision we can make alone.
3. **Replace the logo with their asset pack.** The mark in `web/public/brand/uaepass-logo-*.svg` is
   taken from the UAE Design System's own login block. The official button pack is on their docs
   site, behind a link that could not be fetched automatically.
4. **Register the callback and logout URLs**, and link staff accounts by Emirates ID.

---

## 2 · The partner apps

Two proposed apps on the existing `/app` surface, chosen by the signed-in account's role as the
responder and citizen apps already are (docs/00 D-03).

| | Hospital app | Civil Defence / Police app |
|---|---|---|
| Role | `hospital_ed`, bound to **one** department | `civil_defence`, `police_field` |
| Demo accounts | `HED-04A1` Fakeeh, `HED-09C3` Trellis, `HED-13B2` HMS Mirdif | `CDF-5A2E`, `POF-7C1D` |
| Told | A heads-up when the incident is raised; the pre-alert when the crew leaves for it | When the correlation engine says the incident needs them, with its reasons |
| Answers | Acknowledges and names a bay; capacity; diversion | Acknowledged, en route, on scene, under control, stood down |
| Sees | Only its own department's alerts | Only its own agency's alerts, plus who else is coming |

**Who is told what** comes from engines that already existed: the hospital ranking for the
department, and `engines/correlation.js` for the agencies (a fire brings Civil Defence, a collision
brings the Police). Entrapment now brings Civil Defence as well.

**A person holding the app answers.** With no app open, or one left unanswered for about a minute,
a simulated party answers instead, so a demonstration never stalls. Every record it touches is
marked `simulated` and says so on screen (the README's rule 8). There is no live link to any
hospital system, Civil Defence system or police system in this build.

**Partner vehicles are simulated**, at forward posts in `config/poc.js`, because the seed's nearest
fire station is 9 km from the trial corridor. They are not in the fleet numbers: the console's
"eight ambulances" stays eight.

The record is `partner_alerts`. `agency_notifications` remains the measured SLA clock, and an
agency's first answer stops it.

---

## 3 · Major incidents

"One at a time" (sim/live.js) was a choice about telling a story to a room. A real service does
not get to choose, so the fourth scenario breaks it deliberately: a collision with a driver trapped,
a vehicle fire beyond it and a shunt in the queue, on 650 m of Al Ruwayyah St within twelve seconds.

`engines/cluster.js` groups incidents within 800 m and 20 minutes of each other. Three incidents, or
five patients, is a **major incident**. These are rules, not a model, and it says so.

What the platform then does:

| | |
|---|---|
| Allocate | The most urgent chooses first. A crew taken by another incident makes the AI re-rank for the next, and the log says so |
| Crew up | More patients than one ambulance carries (more than two) brings a second, but only once every incident in the group has its first |
| Spread | Hospital ranking moves to surge weights (`engines/hospital.js`), so the nearest ED is not given everyone. A clinical need such as burns still decides first |
| Alert once | One alert for the event, not one per incident |
| Show | One ring on the map, one panel, the rail's rows grouped, and the camera holding the whole scene rather than riding with one crew |

Each incident stays an ordinary incident with its own clock, AI log and report.

**To run it:** the **Major incident** button on the live map's demo chip, whenever nothing else is
live. It also comes round as scenario 4 of 4.

---

## 4 · Deploying this change

```bash
npm run db:schema    # additive: new columns and tables, safe on live data
npm run seed:users   # adds the partner accounts and demo identities, restores demo passwords
```

No reseed is needed. Add the `UAEPASS_*` keys to `server/.env` only if you are leaving demo mode.
