# ERSS on Astrikos Studio

How the ERSS POC (`https://erss.astrikos.xyz:8443`) runs on **Astrikos Studio**
(`https://studio.demo.holasia.ai`): Studio holds the ERSS data model, computes the KPIs and
trains and runs the ML. Viz shows the result next to the ERSS console itself.

## What is in Studio now

Everything carries the ERSS name, category, folder or tag. Nothing is in a "miscellaneous" folder.

| Where in Studio | What | Made by |
|---|---|---|
| Asset Inventory → categories | **Emergency Response** (code `ERSS`); measurement category **Emergency Operations** | `build-erss-platform.mjs` |
| Asset Inventory → profiles | **ERSS Response Zone**, **ERSS Hospital ED**, **ERSS Ambulance**, with measurements `ERSS_Calls`, `ERSS_P1Calls`, `ERSS_ResponseP50Sec`, `ERSS_WithinTargetPct`, `ERSS_EdArrivals`, `ERSS_EdOccupancyPct`, `ERSS_Missions` | 〃 |
| Infrastructure | **Dubai Emirate (ERSS)** (State) → **Dubai (ERSS)** (City) | 〃 |
| Assets | 37: 12 response zones (the 11 busiest plus Dubai Silicon Oasis), 14 hospital EDs, the 11 trial ambulances. Each has a position and the tag `ERSS=Dubai` | 〃 |
| KPI Manager → `kpi/erss` | 8 KPIs: per-zone calls, P1 calls, response time, % within target; per-hospital ED arrivals and occupancy; per-ambulance missions; calls across the zones. Thresholds on response time (8 / 12 min), within target (90 / 80 %) and ED occupancy (85 / 95 %). **Created stopped**: they start once Konnekt has data (see "Go live") | `build-erss-platform.mjs --kpis` |
| ML (Execution flows) | **ERSS · Zone demand forecast** (Prophet), **ERSS · Demand surge detection** (Isolation Forest), **ERSS · Response time & target breach** (XGBoost regression and classification) | `train-erss-models.mjs` |
| Viz | **ERSS · Command Overview**, **Performance & Insights**, **AI & Forecasts**, **Live Console**, **Field & Citizen App** | `push-erss-to-studio.mjs` |
| Konnekt | **ERSS Operations** connector plus 87 mappings: **not created yet**, it needs the adapter deployed | `build-erss-platform.mjs --connector` |

### What the models found (90 days of ERSS history, 9 Sep – 7 Dec 2026)

| Model | Learns | Result on held-out data |
|---|---|---|
| Demand forecast · Prophet | calls per day across the 12 zones (weekly pattern) | MAPE 12.1 %, MAE 21 calls/day; next 14 days ≈ 2,990 calls, with the usual Friday dip |
| Surge detection · Isolation Forest | the normal calls / P1 calls for each hour and weekday | flags about 10 % of hours as unusual; last week 24 hours, 11 of them surges (e.g. 29 calls at noon where 12 is typical) |
| Response time · XGBoost | what is known at dispatch (priority, kind, zone class, hour, weekday, unit kind, routed ETA) → call-to-scene time | R² 0.95, MAE 32 s |
| Target met / missed · XGBoost | the same features → within the priority target or not | accuracy 98.9 % (baseline: 91.4 % of calls are within target), F1 0.994 |

Most of the response-time signal comes from the routed ETA, which ERSS knows at dispatch. Without
it, R² is about 0, so the ETA is what makes the model useful.

## The design

```
 ERSS server (erss-api.astrikos.xyz:8443)          Astrikos Studio
 ┌───────────────────────────────────┐            ┌──────────────────────────────────────────────┐
 │ Postgres/PostGIS: incidents, units │            │ Asset Inventory: ERSS zones, EDs, ambulances  │
 │                                    │  Konnekt   │       ▲  measurements (TimescaleDB)            │
 │ /api/studio/timeseries  ───────────┼──hourly───▶│ Konnekt "ERSS Operations"                     │
 │   {ts, key: <ref>.<Measurement>,   │  pull      │       ▼                                        │
 │    value} per zone/ED/ambulance    │            │ KPI Manager kpi/erss  (thresholds → alerts)    │
 │                                    │            │                                                │
 │ export-erss-sample.mjs ─── CSV ────┼───────────▶│ ML: train · predict (Execution flows)          │
 │                                    │            │       ▼ forecast, surge hours, metrics         │
 │ /api/studio/*  (live tiles, maps)──┼─external──▶│ Viz: ERSS · Command Overview / Performance /   │
 │ the console + app (SPA) ───────────┼──iframe───▶│      AI & Forecasts / Live Console / App       │
 └───────────────────────────────────┘            └──────────────────────────────────────────────┘
```

- **Studio owns the analytics.** It trains the models, keeps them and answers predictions. KPIs are
  computed by Studio's KPI runner over Studio's own measurement store. ERSS only supplies data.
- **ERSS keeps operations.** Dispatch, the sim, websockets and the call-taker AI stay in the ERSS
  server. Its console is embedded in Viz unchanged.
- **Results come back to ERSS.** Whatever Studio computes reaches the ERSS console through the
  Studio bridge (below), and the console shows it on the pages people already use, each figure
  tagged with the Studio flow that computed it. ERSS computes it only as a labelled fallback.
- **One list of what is shared.** `server/config/studio.js` names the zones and measurement keys. The
  adapter emits them and the Studio builder creates the matching assets, so the two cannot drift.

## Results back to ERSS: the Studio bridge

`server/services/studioBridge.js` is ERSS's side of the results contract. Every result, from any
Studio feature, has one shape:

```json
{ "type": "forecast", "key": "zones:daily-calls", "computed_at": "2026-12-15T06:00:00Z",
  "valid_until": "2026-12-15T08:00:00Z",
  "source": { "kind": "model", "name": "ERSS · Zone demand forecast", "model": "forecasting_Prophet_….pkl" },
  "payload": { … } }
```

`type` is one of `kpi.value forecast anomaly advisory alert cluster foresight coverage report
parameters model prediction`. Results reach ERSS two ways:

| Road | How | Used for |
|---|---|---|
| **Push** | Studio posts one result, or an array of up to 100, to `POST /api/studio/results` with `X-Studio-Push-Key: <STUDIO_PUSH_KEY>`. From a Studio flow, this is an *External API Call* action. | Results Studio produces on its own schedule (flows, Insight Builder, alerts) |
| **Pull** | Every `STUDIO_PULL_SEC` (300 s), the bridge signs in to Studio and reads: the ERSS model cards and scores, the `kpi/erss` KPI values, the 14-day forecast (the forecast model run now) and the last 168 hours scored by the surge model. | What Studio holds but does not send |

Each result is stored in `studio_results`, one row per `(type, key, computed_at)`. A repeat
replaces that row, so push and pull never double up. Each new or changed result is announced to
open consoles as `studio:result`. Past `valid_until`, the console marks a result *out of date*,
and operations never wait on Studio.

For the console: `GET /api/studio-ai` (latest per key, plus the bridge's status),
`GET /api/studio-ai/history?type=&key=`, and `POST /api/studio-ai/pull` (scenario controllers:
pull now).

For Studio's own incident flows, the adapter also serves `GET /api/studio/incidents?since=`. It
returns one row per incident with stage times, durations, zone, unit and outcome, and nothing
personal. Pass back `next_since` to get only what changed.

## Studio-first values, with ERSS as the fallback

The console's analytic figures are computed in Studio and only fall back to ERSS's own engines when
Studio has nothing current. `server/services/analyticsSource.js` decides, per value:

| Value (feature) | Studio flow | Studio result | Fresh for | Where it shows |
|---|---|---|---|---|
| Today's response KPIs (`kpi.today`) | `flows/erss/erss_live_kpis`, every minute | `kpi.value` / `live:today` | 3 min | Dashboard hero tiles, Command Centre KPI strip, today-by-hour chart |
| Demand forecast (`demand.forecast`) | `flows/erss/erss_demand_forecast`, hourly | `forecast` / `community:<ref>:hourly-demand` + marker `communities:hourly-demand` | 2 h | Analytics → Demand, the forecast layers and reports |
| Advisories: equity, coverage gap, pre-empt shortfall (`advisories`) | `flows/erss/erss_advisories`, every 15 min | `advisory` / `erss:advisories` | 45 min | Command Centre → AI advisories |
| Advisories: demand anomaly, response breach, within-target drop, hospital load (`advisories.rules`) | Measurement Monitor rules, read by the bridge | `advisory` / `erss:rules` | 2 h | Command Centre → AI advisories |

- **Fresh Studio result → Studio's value.** It must also be for the same period (today's KPIs from
  GST midnight). Otherwise ERSS computes it, as it always did, and labels it *ERSS fallback* with the
  reason: no Studio result yet, out of date, or for another period.
- **Zone-scoped users** always get ERSS's own figures, because Studio computes city-wide ones.
- **The forecast and advisory loops** in ERSS stop while Studio's results are fresh, and restart on
  their own when they are not (the forecast rolls locally at most once an hour). The advisory loop
  does this per detector: while the rules are fresh ERSS leaves out its anomaly detector, and while
  the flow is fresh it leaves out equity, coverage and pre-empt.
- **Every value carries `provenance`**: `{source:'studio'|'erss', name, computedAt, reason, studioAt}`.
  The console shows it as a tag (*Studio · 10:37* or *ERSS fallback*, with the reason on hover), and
  the status bar shows *Analytics: Studio 2 of 3* with each value's source.
- **Shadow check**: every 5 minutes, while Studio supplies `kpi.today`, ERSS also computes it and
  compares (`GET /api/studio-ai/sources` → `shadow`). Both engines run the same method, so the
  differences should be 0.
- **Alerts**: after 10 minutes on fallback for a value Studio had been supplying, a warning
  ("Analytics on ERSS fallback"); when Studio's value is back, an info notice.
- **Switches**: `ANALYTICS_SOURCE=auto|studio|local` (default `auto`) and per value
  `ANALYTICS_SOURCE_OVERRIDES=kpi.today=local,advisories=studio`. `local` is ERSS only (labelled
  *ERSS*, not *fallback*); `studio` still falls back if Studio has nothing.

The flows are plain Python (standard library only), one function each, so they run the same on a
laptop and in Studio's Airflow:

```powershell
node ops/studio/build-erss-flows.mjs                 # functions/erss/* and flows/erss/*, no schedule
$env:ERSS_STUDIO_KEY = "<STUDIO_API_KEY>"; $env:ERSS_PUSH_KEY = "<STUDIO_PUSH_KEY>"
node ops/studio/build-erss-flows.mjs --keys --schedule   # once the adapter is live (step 1 below)
node ops/studio/build-erss-flows.mjs --run erss_live_kpis
node ops/studio/build-erss-flows.mjs --status
```

Each run reads `/api/studio/incidents`, `/api/studio/demand-history` or `/api/studio/advisory-inputs`
with the read key and posts its result to `/api/studio/results` with the push key. Rebuilding after a
code change re-syncs the schedule, so the next run uses the new code.

### Advisories: Studio's rules engine plus one flow

ERSS's advisories are split by what Studio's rules engine (Measurement Monitor) can express.

**Rules** (`build-erss-rules.mjs`): per-asset conditions on the ERSS measurements, in three use cases.

| Use case | Rule | Condition | Becomes in ERSS |
|---|---|---|---|
| ERSS · Response performance (3-day window, hourly) | R-ERSS-RESP-001 | `ERSS_ResponseP50Sec` > 480 s in ≥ 50 % of hours | `response-breach-v1`, DCAS |
| | R-ERSS-TGT-001 | `ERSS_WithinTargetPct` < 80 in ≥ 50 % of hours | `within-target-drop-v1`, DCAS |
| ERSS · Hospital load (2 h window, every 15 min) | R-ERSS-ED-001 | `ERSS_EdOccupancyPct` > 85 | `hospital-load-v1`, DHA |
| ERSS · Demand anomaly (7-day window, hourly) | R-ERSS-DEM-001 | custom detector: ERSS's EWMA robust z-score (`flows/erss_demand_anomaly_detect.py`) | `ewma-robust-z-v1`, DCAS: the same detector and dedupe key as ERSS's own |

Each rule has an ERSS · insight template and advisory template (title and recommendation). The bridge
reads the use cases' open events and latest insights on every pull (and at once when nudged), and
ERSS files them as advisories by zone or hospital ref. `--nudge` adds an automatic *Send to ERSS*
action (External API Call → `POST /api/studio/advisories/nudge`, push key) to each rule; it only
triggers the read, so what ERSS files is always what it reads from Studio.

The rules work on readings in Studio's measurement store. `load-erss-readings.mjs` copies them in
from the ERSS adapter through CSV Data Ingestion (`--hours N` for a top-up, `--dry` to check),
until the Konnekt connector (step 2 below) keeps them current.

```powershell
$env:ERSS_STUDIO_KEY = "<STUDIO_API_KEY>"
node ops/studio/load-erss-readings.mjs --hours 24           # top up the last day
node ops/studio/build-erss-rules.mjs                        # use cases, templates, rules
$env:ERSS_PUSH_KEY = "<STUDIO_PUSH_KEY>"
node ops/studio/build-erss-rules.mjs --nudge                # once the adapter is live
node ops/studio/build-erss-rules.mjs --run                  # evaluate now
node ops/studio/build-erss-rules.mjs --status               # rules, actions, latest insights
```

**The flow** `flows/erss/erss_advisories`: equity (distance-controlled p90), expected coverage gap
(MEXCLP, one relocation) and pre-empt shortfall need incident, fleet and pre-empt data across the
city rather than one asset's readings, which the rules engine cannot express. The flow is a
line-for-line port of ERSS's engines and gives the same advisories on the same inputs (checked on
the live inputs and 12 altered sets, all three detectors, no differences).

The console's advisory hub labels each advisory *Studio* or *ERSS* by who last computed it.

### The console's pages: computed in Studio, on the pages people already use

There is no separate Studio page in the console. The figures on the existing pages are computed in
Studio, and each one says so. Every analytics page is covered: **Insights → Overview, Performance,
Comparison, Call centre, Radial search, AI advisory**, the **Events** medical-cover plans, and the
**Dashboard**'s hour profile. **Live operations** and **Replay** show the live record, not analytics,
and stay on ERSS, which is the system of record.

| Console endpoint | Studio flow | Feeds |
|---|---|---|
| `/api/insights/almanac`, `/monthly`, `/daily`, `/call-types` | `flows/erss/erss_overview` (*ERSS · Overview*) | Insights → Overview: the headline cards, monthly and daily trends with forecast, busiest hours, top and bottom 10 call types. Also the Executive view's daily trend. |
| `/api/insights/performance`, `/eta-accuracy` | `flows/erss/erss_performance` (*ERSS · Performance*) | Insights → Performance: the stage breakdown, by station and by zone class, trend, pre-emption, ETA accuracy. Also the Dashboard's *today by hour* expected profile and the Executive view. |
| `/api/insights/compare` | `flows/erss/erss_comparison` (*ERSS · Comparison*) | Insights → Comparison: this window against the two before, by kind, zone, unit type and hour. |
| `/api/insights/call-centre` | `flows/erss/erss_call_centre` (*ERSS · Call centre*) | Insights → Call centre: call handling by hour, day, source and class, with its forecast. |
| `/api/insights/radial`, `/geo` | `flows/erss/erss_radial_search` (*ERSS · Radial search*) | Insights → Radial search: everything inside a circle, and the demand surface (hexagons, heatmap, hour of day). |
| `/api/events/:ref/plan` | `flows/erss/erss_events` (*ERSS · Events*) | Events: each gathering's medical-cover plan. The flow reads the event permit from `GET /api/studio/event-inputs?ref=` and the call history around the venue from the database. |
| `/api/live/advisory/past`, `/incidents/:ref/foresight/retro` | `flows/erss/erss_ai_advisory` (*ERSS · AI advisory*) | Insights → AI advisory, past incidents: the forecast the AI would have issued at dispatch, checked against the record. Live incidents stay on ERSS's live engine. |

Each flow is a line-for-line Python port of the ERSS service, compared case by case against it with
no differences: Comparison 30 cases, Call centre 33, AI advisory 463 (including the whole forecast
engine), Events 3 events (7,537 values), Radial search 77. The only differences seen were caused by
the live data changing between the two runs, and by the order of rows the database returns for the
demand surface, which has no `ORDER BY`.

A page answer can be large: the demand surface for a year with its hours is about 0.9 MB. ERSS
takes page answers up to 1.9 MB. The flow posts a large one on its own and leaves anything over
about 1.8 MB to ERSS (three years on the finest grid with hours, about 2.4 MB). That view then shows
*ERSS fallback*.

**How it shows.** Under each page's filters, one line: *Every figure on this page is computed in
Astrikos Studio by the ERSS · Overview flow · 13:28 GST*, with the flow's path
(`flows/erss/erss_overview`) and **Open in Studio**, a link to the flow in Studio's flow library.
Each card has its own tag with the same link. When a card falls back, its tag says *ERSS fallback*
and why, and the line says how many panels Studio computed.

**How it works.** The data stays on the ERSS server. The page flows read the ERSS database through a
read-only account (below) and run the same queries and methods as ERSS's own `services/insights.js`;
they are line-for-line Python ports (144 filter and setting combinations compared, no differences).

1. The console asks ERSS for a figure, with the page's filters and settings.
2. ERSS remembers the request (`studio_requests`) and looks for Studio's answer to exactly that
   request (`studio_results`, type `insight`, key `insight:<endpoint>:<hash of the settings and
   filters>`).
3. **Fresh answer (10 min)** → Studio's figure, labelled *Studio · hh:mm*.
4. **No fresh answer** (a new filter, say) → ERSS marks it waiting and starts the flow in Studio
   at once. If the flow has answered in the last 30 min, ERSS waits up to `STUDIO_INSIGHT_WAIT_MS`
   (8 s) for it. Measured on the same data: 0.3–0.4 s for a new filter, 1 ms for one Studio already
   answered.
5. **Still nothing** → ERSS computes it itself and labels it *ERSS fallback* with the reason:
   *Studio is slow to answer*, *the flow is not running*, *no Studio result yet*, or *out of date*.
   Studio's answer is used from the next request on.

Each run of a page flow (every 5 minutes, and whenever ERSS starts it) asks
`GET /api/studio/insight-requests?flow=overview` for what the console has asked in the last 6 h
without a current Studio answer, waiting ones first, then the most asked. It computes them and posts
them to `/api/studio/results` in batches of 4, within a 50 s budget. So the default views stay
answered by the schedule, and only new filters wait for Studio. Requests nobody has asked for in
7 days are deleted.

Switches: `ANALYTICS_SOURCE_OVERRIDES=insights.overview=local` (or `insights.performance`,
`insights.comparison`, `insights.callcentre`, `insights.radial`, `insights.events`,
`insights.advisory`) gives ERSS's own figures, labelled *ERSS*. The status bar counts them as
*Analytics: Studio n of m*.

### Studio's ML models, at every dispatch

`services/studioPredict.js` asks Studio's two XGBoost models (*ERSS · Response time & target
breach*) about each incident once an ambulance is offered: the response time expected and the
chance the priority's target is met, from the priority, kind, zone class, unit type, hour, weekday
and the route's ETA. It calls `POST /api/v2/execution-flows/ml-predict/` (about 0.3 s) and keeps
the answer as a Studio result (type `prediction`, key `incident:<ref>`). The AI advisory card shows
it, beside what happened on a past incident.

**Held to account.** Every 30 minutes ERSS runs both models on the last 200 completed responses. A
model is shown only if it beats the plain baseline: a fifth less error than the average response
time, and at least a point more right than always saying *within target*. A model that fails is
held back: the card says so, with the numbers, and gives no figure.

The current models fail: response time is off by about 3 min against 2 min 15 s for the average
alone, and the target model is right 92.5% of the time, the same as always saying *within*. Studio's
predictor gives nearly the same answer, about 190 s, whatever the route's ETA, hour or kind, even on
the training file's own rows (an error of 221 s against 32 s on Studio's training card). So the
problem is in how Studio trains or serves these two models, not in ERSS's inputs. They need
retraining (or Studio's predictor fixing) before the card shows a figure.

### The Data sources page

Console → **Data sources** (`/data-sources`, key `g s`) shows every API a console page reads and
where its data comes from right now:
- *Astrikos Studio · hh:mm*, with a link to the flow;
- *ERSS fallback*, with the reason;
- *Studio ML* (held back, with the reason, while the models fail their check);
- *Live · ERSS* (the system of record);
- *ERSS · not yet on Studio*.

Below that are the Studio flows (requests waiting, answers held, median compute time, last answer),
the connection to Studio, and the ML models with their training metrics. **Check against recent
responses** runs the models' check now. It reads `GET /api/studio-ai/catalogue` (`?backtest=1`
for the check) and refreshes every 15 s and whenever a source changes.

#### The read-only database account

`sql/studio-reader.sql` creates `erss_studio_reader`: login only, read-only by default, 30 s
statement timeout, at most 8 connections. It can read the response views, zones, agencies, stations
and pre-emption events, and only the non-personal columns of `incidents`, `units`, `assignments`,
`hospitals`, `agency_notifications`, `makani_points` and `patients`. There are no caller names or
phone numbers. For `patients` it reads only when the hospital was pre-alerted. Two place columns,
`access_note` (the crew's access instruction) and `makani` (a building's address number), are
granted for the AI advisory and Radial search; leave those lines out and those two pages stay on
ERSS. Run it once on the ERSS server:

```
psql -d erss_db -v reader_password="'<a long random password>'" -f ops/studio/sql/studio-reader.sql
```

Studio's Airflow then needs to reach Postgres. Either:
- **Allow-list**: `listen_addresses` to include the public interface; a `hostssl erss_db
  erss_studio_reader <Studio's egress IP>/32 scram-sha-256` line in `pg_hba.conf`; the firewall open
  on 5432 for that address only. Then the DSN is
  `postgresql://erss_studio_reader:<pw>@<server>:5432/erss_db?sslmode=require`.
- **Or a tunnel** from the Studio side, if its network allows one, so 5432 stays closed.

Build the page flows with the DSN stored in them (alongside the keys):

```powershell
$env:ERSS_DB_DSN = "postgresql://erss_studio_reader:<pw>@<server>:5432/erss_db?sslmode=require"
node ops/studio/build-erss-flows.mjs --keys --schedule
node ops/studio/build-erss-flows.mjs --only erss_overview --keys --schedule   # one flow
```

The page flows import `psycopg2`; the other flows need only the standard library. Before turning
the schedule on, run one (`--run erss_overview`) and check its log in Studio: a missing module or
a refused connection shows there, and the console keeps showing *ERSS fallback* until it is fixed.

## Files

| File | Does |
|---|---|
| `build-erss-platform.mjs` | Builds the ERSS data model in Studio: categories → profiles → infrastructure → assets → tags, plus `--kpis`, `--connector`, `--play`, `--remove`. Idempotent. |
| `export-erss-sample.mjs` | ERSS DB → `data/*.csv`: hourly demand per zone, city-wide hourly and daily demand, and one row per incident with numeric features. |
| `train-erss-models.mjs` | Drives Studio's ML wizard: create execution → upload CSV → analyse → train → save. Then asks Studio for the 14-day forecast and last week's surge hours → `data/ml-results.json`. |
| `erss-studio.spec.mjs` | The Viz dashboard as data: pages, cards, grid positions, and where each card's data comes from (`src` = ERSS adapter, `ml` = Studio's ML output). |
| `push-erss-to-studio.mjs` | Builds the spec in Viz through Studio's REST API. Re-runnable: deletes its previous build, then rebuilds. |
| `show-erss-platform.mjs` | Read-only listing of everything ERSS in Studio: profiles and units, assets, KPIs and their state, each ML execution with its dataset, model files and scores, Konnekt, Viz pages. |
| `build-erss-flows.mjs`, `flows/*.py` | The analytics Studio runs for the console: live KPIs, the demand forecast and the equity / coverage / pre-empt advisories, as Studio functions and scheduled flows under `erss`. `--keys`, `--schedule`, `--run`, `--status`, `--remove`. |
| `build-erss-rules.mjs`, `flows/erss_demand_anomaly_detect.py` | ERSS's advisory rules in Measurement Monitor: three use cases, their templates, four rules (one custom detector). `--nudge`, `--run`, `--pause`, `--status`, `--remove`. |
| `load-erss-readings.mjs` | ERSS zone and hospital readings → Studio's measurement store through CSV Data Ingestion. `--hours`, `--dry`, `--replace`. |
| `../../server/services/analyticsSource.js` | Studio-first with ERSS fallback, per value: freshness, provenance, shadow check, fallback alerts. |
| `studio-client.mjs` | Small Studio API client (cookie session + CSRF, login via `email`/`password`). |
| `dump-studio.mjs` | Snapshots Studio's Viz model to `snapshot/`, to see how existing pages are built. |
| `../../server/routes/studio.js` | The ERSS side, `/api/studio/*`: tiles and maps in Studio's shapes, `/timeseries` for Konnekt, `/incidents`, `/demand-history` and `/advisory-inputs` and `/insight-requests` for the flows, `/scope` for the builder (read key, GET only). Also `POST /results`, where Studio pushes results, and `POST /advisories/nudge`, the rules' *Send to ERSS* action (push key). |
| `../../server/services/studioBridge.js` | The Studio bridge: checks and stores pushed results, pulls the rest from Studio every 5 minutes, announces each one to the console. |
| `../../server/routes/studioAi.js` | `/api/studio-ai`: Studio's results as the console reads them. |
| `flows/erss_overview.py`, `flows/erss_performance.py`, `flows/lib/erss_insights_lib.py` | The page flows: Insights → Overview and Performance (and the Dashboard's hour profile), ported from `server/services/insights.js`, reading the ERSS database read-only. The library holds the filter builder, the forecast and the request loop; the builder puts it in front of each page's code. |
| `sql/studio-reader.sql` | The read-only database account the page flows use. |
| `../../server/services/studioInsights.js` | ERSS side of the page flows: request keys, the `studio_requests` queue, serve Studio's answer or start the flow and wait, else fall back. |
| `../../web/src/shared/source/SourceTag.tsx`, `SourceLine.tsx` | The *Studio · hh:mm* tag on each card and the line under each page's filters, both linking to the flow in Studio. |
| `../../server/config/studio.js` | The shared list: zones, measurement keys, Konnekt table name, and which Studio ML executions and models the bridge reads. |
| `.studio-state.json`, `data/`, `snapshot/` | Ids of what the scripts created, CSVs and ML results, Studio dumps. All git-ignored. |

All scripts read `STUDIO_USER` / `STUDIO_PASS` from the environment:

```powershell
$env:STUDIO_USER = "admin@astrikos.ai"; $env:STUDIO_PASS = "<studio password>"
```

## Go live: step by step

### 1. Deploy the adapter to the ERSS server (once)

Ship this commit with the usual redeploy (REDEPLOY.md: on the server it is `git pull` in the
`erss` clone, then restart `erss_be_4327`). Before the restart, add to `erss/server/.env`:

```
STUDIO_API_KEY=<generate: node -e "console.log(require('crypto').randomBytes(24).toString('base64url'))">
STUDIO_ACTOR_REF=ADM-0001
STUDIO_PUSH_KEY=<generate another, the same way; never the same as STUDIO_API_KEY>
STUDIO_URL=https://studio.demo.holasia.ai
STUDIO_BRIDGE_USER=<the Studio account the bridge signs in as>
STUDIO_BRIDGE_PASS=<its password>
STUDIO_PULL_SEC=300
```

Give the bridge its own Studio user (for example `erss-bridge`), not an admin. It needs to read
KPIs and ML executions and to run predictions, and it must not have MFA. Leave the three
`STUDIO_URL` / `STUDIO_BRIDGE_*` lines out to keep the pull off. Pushes still work.

The `studio_results` table creates itself on first start. It is also in `db/schema.sql`.

Check it. Expect JSON with the key and 401 without it:

```
curl -s -H "X-Studio-Key: <key>" https://erss-api.astrikos.xyz:8443/api/studio/scope
curl -s -H "X-Studio-Key: <key>" "https://erss-api.astrikos.xyz:8443/api/studio/timeseries?page_size=5"
curl -s -o /dev/null -w "%{http_code}\n" https://erss-api.astrikos.xyz:8443/api/studio/kpis
```

The key signs Studio in as `STUDIO_ACTOR_REF` for **GET requests only**. A POST/PATCH/DELETE with the
key gets 403, so a leaked key can read but cannot change anything.

Then check the bridge. The server log should show `[studio-bridge] pulling from Studio`. After about
15 s, the status bar in the console should show *Analytics: Studio …*, and **Insights → Overview**
should say *Every figure on this page is computed in Astrikos Studio* once the page flows run. A push test should return `{"received":1,"stored":1,…}`,
and `401` with a wrong key:

```
curl -s -X POST https://erss-api.astrikos.xyz:8443/api/studio/results -H "content-type: application/json" -H "X-Studio-Push-Key: <push key>" -d '{"type":"advisory","key":"test:deploy","computed_at":"2026-12-15T00:00:00Z","source":{"name":"deploy check"},"payload":{"text":"ok"}}'
```

### 2. Connect Konnekt, then start the KPIs

```powershell
$env:ERSS_STUDIO_KEY = "<the STUDIO_API_KEY>"
node ops/studio/build-erss-platform.mjs --connector
```

This creates the **ERSS Operations** connector (REST → TimescaleDB, `GET /api/studio/timeseries`, key
in `X-Studio-Key`, incremental on `since`, 5,000 rows a page). It also creates one mapping per asset
measurement: `erss_ops.Z-C0704.Calls` → asset *Dubai Silicon Oasis (Z-C0704)*, measurement
`ERSS_Calls`, and so on, 87 in all. The first pull backfills 90 days (about 130,000 rows).

When Konnekt shows data points for the connector:

```powershell
node ops/studio/build-erss-platform.mjs --play
```

### 3. Switch the live tiles to live mode

```powershell
node ops/studio/push-erss-to-studio.mjs --only "Command Overview"
node ops/studio/push-erss-to-studio.mjs --only "Performance & Insights"
```

Each card becomes an `external` data source on the adapter that refreshes every 30 s. Today they
are in **snapshot** mode, with numbers frozen on 14 Dec.

### 4. Open it

`https://studio.demo.holasia.ai/platform/viz` → sidebar → **ERSS · …**

## Day-to-day

| Want to… | Do |
|---|---|
| Retrain on fresh data | `node --env-file=server/.env ops/studio/export-erss-sample.mjs --until <yyyy-mm-dd>` → `node ops/studio/train-erss-models.mjs` → `node ops/studio/push-erss-to-studio.mjs --mode snapshot --only "AI & Forecasts"` |
| Refresh the forecast and surge hours only | `train-erss-models.mjs --forecast`, then the push above |
| Move, resize or add a card | edit `erss-studio.spec.mjs`, then re-run the push for that page |
| Add a zone or measurement | edit `server/config/studio.js`, deploy, then `build-erss-platform.mjs --kpis --connector` |
| Remove the dashboard | `push-erss-to-studio.mjs --remove` |
| Remove the data model and KPIs | `build-erss-platform.mjs --remove` (KPIs go with their runner flows) |
| See everything ERSS in Studio, with model scores | `node ops/studio/show-erss-platform.mjs` |
| See how other Studio pages are built | `node ops/studio/dump-studio.mjs` → `snapshot/` |

Editing a generated page by hand in Page Builder works, but the next push overwrites it. Put lasting
changes in the spec.

## Studio facts learned the hard way

**API and Viz**
- Login body is `{ email, password }` (not `username`). The session is a cookie plus `X-CSRFToken`.
- Page templates take **`layout_id`** and **`mappings`** `[{page, block_id, card_id}]`. Sending
  `layout` / `card_mappings` is accepted and silently ignored.
- Layout cells are numbered row-major, 12 wide: `top_left = (row-1)*12 + col`. In `coordinates`, `x`
  is the **row** and `y` the column. `row_height_rem` is the grid's total height.
- `is_nav: true` on a page creates its sidebar entry; creating a navigation row as well duplicates
  it. No navigation entry on this Studio has a parent, so the ERSS pages are grouped by their
  `ERSS · ` prefix, not nested.
- **Card titles are unique across all of Studio.** The push checks the spec for repeats.
- The external proxy wraps responses in `entity_list`, **rounds numbers to 2 decimals** (lat/lng ≈ 1 km)
  and turns numeric strings into numbers.
- On the light theme a Metric tile with `threshold` bands draws its title in white, so
  `/api/studio/kpi/:key` leaves bands out unless `?bands=1`.
- Table columns come back in Studio's order. Metric Bar colours by **series**, not per bar, so to
  highlight bars put them in their own series. Metric Line draws `null` as a gap, which is how actual
  and forecast share one axis.

**Assets and KPIs**
- Assets are written with `profile_id` / `infrastructure_id`; `profile` / `infrastructure` are
  read-only and silently dropped. The same goes for asset profiles (`category_id`) and measurement
  profiles (`unit_id`, `category_id`): without the `_id` the profile shows Category "-" and the
  measurement no unit. The builder sends the `_id` fields and patches older items. Tags: `PATCH /api/assets/<id>/tags/ {mode:"append", tag_ids}`.
- Infrastructure types nest strictly: a City's parent must be a State, under the Country root.
- Every KPI gets a runner flow, `kpi/kpi-runner-<id>`, in the `kpi/` root. Studio puts it there for
  every KPI and manages it; delete KPIs with `delete-with-dependents` so the runner goes too.
- `POST /api/kpis/preview-draft/` checks a KPI definition without creating anything.
- Konnekt only **pulls** (REST, Postgres, MSSQL, MongoDB, Redis …) or subscribes to an MQTT broker
  (Device Protocols). It has no endpoint ERSS can push readings to. **History can be loaded by file**,
  though: Data Exchange → Import → CSV Data Ingestion takes one CSV per asset (file name = asset
  name, column headers = measurement keys), or a ZIP of them. Its default conflict rule, *Overwrite*,
  clears the whole time range the file covers, so use *Skip* when topping up.

**Measurement Monitor and actions** (Studio's own insight and advisory engine)
- A Use Case (run period, data window, cooldown) holds Rules. A Rule watches one measurement on an
  asset profile and raises an Insight (insight template, with {count} {total} {pct} {metric}
  {threshold}) and optionally an Advisory (advisory template: title + recommendation).
- Detection can be a pattern, an operator and threshold tree, or **Flow**: Studio builds a starter
  flow (fetch → detect → emit) and files it under `flows/insights/custom`, outside `flows/erss`.
- Actions on a Rule run manually or automatically. *External API Call* posts the advisory context to
  a URL with a static token in any header and no prefix, so it can reach `/api/studio/results` with
  `X-Studio-Push-Key`. The exact body it sends is not documented: test it before mapping it.
- API (`/api/measurement-monitor/`): `usecases/` (`usecase_name`, `asset_profile_ids`,
  `run_period_mins`, `evaluation_window_mins`, `cooldown_hours`, `is_active`; `…/evaluate-now/`,
  `…/insights/`), `rules/` (`rule_id`, `parameter_name`, `measurement`, `operator`, `threshold`,
  `eval_mode` any | pct_threshold | trend, `condition_tree`, `detection_mode` predefined | custom,
  `detector_flow`), `insight-templates/`, `advisory-templates/`, `rule-actions/` (`action_type`
  IGNORE | NOTIFICATION | RAISE_TICKET | SET_CONFIGURATION | API_CALL | RUN_SCRIPT), `events/`,
  `action-logs/`, `engine-runs/`.
- **A custom (Flow) rule** runs `func(work, rule_id)` in a flow Studio generates: `work` is
  `{assets: [{id, name}], readings: [{asset_id, timestamp, key, value}]}` for the rule's profile over
  the use case's data window; it returns `[{asset_id, fired, stats}]` per asset. Fetching, cooldown,
  insights, advisories and actions are Studio's own code around it.
- An insight (`usecases/<id>/insights/`) carries `insight_id` (the rule), `entity_name` (the asset),
  `severity`, `insight_text`, `metadata.evidence_metrics` and `advisory {name, recommendation,
  status}`. `events/` adds each finding's `first_seen_at`, `last_seen_at`, `resolved_at` and
  `occurrence_count`.
- CSV ingestion by API: `POST /api/konnekt/csv-import/analyze/` (dry run) and `…/single/` (multipart
  `file`, `duplicate_mode`, `asset_id`).
- KPI Manager variables are aggregates (sum, average, min, max, latest, count) of measurements over a
  window, so medians and 90th percentiles stay in flows.

**Access**
- One user, one role. A role has module access plus data-access policies (Allow / Deny on Asset,
  Infrastructure, Viz Page, Report or Workspace, matched by tag), so a bridge role can be limited to
  `ERSS=Dubai`. System Admin bypasses every policy.

Source: *Studio Technical documentation.pdf* (Astrikos, 396 pages), chapters on ML Flow Builder,
Measurement Monitor, Action Logs, KPI Manager, Konnekt, Data Exchange, and User and Access Management.

**Functions and scheduled flows**
- A function is a Python file whose last line calls it: `result = func(erss_url, read_key, push_key)`.
  Create it as multipart (`code` file, `name`, `category`, `prefix`, and `fields`, a JSON blob of
  `{name, attachment_type: IN|OUT}`); without `fields` the node has no input slots.
- A node's inputs can be set directly: `PATCH /nodes/<id>/ {datastore: {slot: {value, value_type}}}`.
- A flow's schedule is an Airflow DAG (`/api/flows/<id>/airflow/dag/`). The DAG keeps its own copy
  of the code: after changing a function, `PATCH …/dag/current/ {trigger_sync: true}` ("Update from
  latest design") or the old code keeps running. Runs are Python 3.12; `last_runs` carries each
  run's full log.
- List endpoints page 20 at a time, and their `next` links drop one `/api` from the path.
  `studio-client.mjs` and the bridge keep their own path and take only `?page=` from `next`.
- **The ERSS server is behind Cloudflare, which answers Python's default user agent with 403.** The
  flows send `User-Agent: ERSS-Studio-Flow/1.0`.

**ML engine** (`/api/v2/execution-flows/`)
- It takes **numbers only**: text features fail with "could not convert string to float". The export
  encodes priority as a level and one-hot encodes kind, zone class and unit kind.
- Forecast prediction steps in **days** and starts at the end of the **training split**, not the end of
  the data. Train forecasts on daily data and ask for `test days + horizon` periods (the script does).
- A Prophet model trained with regressor columns cannot be used for prediction (`Regressor … missing
  from dataframe`), so the forecast has none. Prophet's weekly seasonality covers weekends.
- Isolation Forest flags hours unusual in **either** direction. The script labels each one a surge or
  a lull against that hour's norm.
- The trained-model list has no delete. Five superseded ERSS models from the first runs stay listed
  under the ERSS executions: two hourly Prophets, an earlier surge model, and two response models
  trained before the ETA feature and the outlier filter. Retraining adds new files; it never replaces
  old ones. The current models are named in `data/ml-results.json`.
- The execution screens (`/execution/<id>`, "ML & AI Central") are in Studio's bundle, but this
  deployment sends them back to `/console`, and ERSS executions do not appear in ML Copilot
  (`/agentic-workbench`), which is a separate system. To see the models and their scores use the
  ERSS · AI & Forecasts page or `show-erss-platform.mjs`.

## Not done yet

1. **Konnekt + KPIs running**: blocked only on deploying the adapter (step 1 above). Until then the
   console's Studio KPI table shows them as stopped, with no value.
2. **KPI cards in Viz**: once the KPIs have values, add `kpi`-source cards (per-zone response time and
   % within target, ED occupancy) to the spec.
3. **Surge → Event Center**: an Insight Builder use case on the surge model or the KPI thresholds, so
   surges raise events and Action Center tasks.
4. **Studio flows on schedule**: `erss_live_kpis` and `erss_demand_forecast` are built in Studio and
   ran there (they reach the ERSS server; it answers 404 until the adapter is deployed). After step 1:
   `build-erss-flows.mjs --keys --schedule`. Until then the console shows ERSS's own figures, labelled
   *ERSS fallback*.
5. **Advisories in Studio**: built. The rules evaluate in Studio now and ERSS files their findings.
   After step 1: `build-erss-flows.mjs --keys --schedule` (the advisories flow) and
   `build-erss-rules.mjs --nudge`. Studio's readings are a one-off load until Konnekt runs; top
   them up with `load-erss-readings.mjs --hours`. The custom demand-anomaly rule runs in Studio
   without errors but has not yet fired there: ERSS's own detector finds no anomaly in the same
   data either.
6. **Page flows** (all seven): built in Studio, not scheduled. After step 1: `sql/studio-reader.sql`
   on the server, Postgres reachable from Studio (allow-list or tunnel), then
   `ERSS_DB_DSN=… build-erss-flows.mjs --keys --schedule`. Until then every card says *ERSS fallback*.
   The role's grants have not been tried on a database yet.
7. **ML models fail their check**: Studio's response-time and target models do no better than the
   baseline (see *Studio's ML models*), so the card holds them back. Retrain them in Studio, or have
   Studio's predictor looked at, then use *Check against recent responses* on the Data sources page.
8. **Scheduled retraining**: a `periodic/erss` trigger that re-exports and retrains, instead of
   running `train-erss-models.mjs` by hand.
9. **Still on ERSS**: the Command Centre's analytics tab (risk, anomaly, equity, coverage, crowd,
   pre-empt), the zone ranking and the playbook corpus. The Data sources page lists them as *ERSS ·
   not yet on Studio*.
