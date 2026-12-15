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
  Studio bridge (below), and the console shows it on **Insights → Astrikos Studio** with where it
  came from. ERSS computes none of it.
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

## Files

| File | Does |
|---|---|
| `build-erss-platform.mjs` | Builds the ERSS data model in Studio: categories → profiles → infrastructure → assets → tags, plus `--kpis`, `--connector`, `--play`, `--remove`. Idempotent. |
| `export-erss-sample.mjs` | ERSS DB → `data/*.csv`: hourly demand per zone, city-wide hourly and daily demand, and one row per incident with numeric features. |
| `train-erss-models.mjs` | Drives Studio's ML wizard: create execution → upload CSV → analyse → train → save. Then asks Studio for the 14-day forecast and last week's surge hours → `data/ml-results.json`. |
| `erss-studio.spec.mjs` | The Viz dashboard as data: pages, cards, grid positions, and where each card's data comes from (`src` = ERSS adapter, `ml` = Studio's ML output). |
| `push-erss-to-studio.mjs` | Builds the spec in Viz through Studio's REST API. Re-runnable: deletes its previous build, then rebuilds. |
| `show-erss-platform.mjs` | Read-only listing of everything ERSS in Studio: profiles and units, assets, KPIs and their state, each ML execution with its dataset, model files and scores, Konnekt, Viz pages. |
| `studio-client.mjs` | Small Studio API client (cookie session + CSRF, login via `email`/`password`). |
| `dump-studio.mjs` | Snapshots Studio's Viz model to `snapshot/`, to see how existing pages are built. |
| `../../server/routes/studio.js` | The ERSS side, `/api/studio/*`: tiles and maps in Studio's shapes, `/timeseries` for Konnekt, `/incidents` for incident flows, `/scope` for the builder (read key, GET only). Also `POST /results`, where Studio pushes results (push key). |
| `../../server/services/studioBridge.js` | The Studio bridge: checks and stores pushed results, pulls the rest from Studio every 5 minutes, announces each one to the console. |
| `../../server/routes/studioAi.js` | `/api/studio-ai`: Studio's results as the console reads them. |
| `../../web/src/console/pages/insights/StudioTab.tsx` | The console page **Insights → Astrikos Studio**: forecast, surge hours, model cards, KPIs. Each result is labelled with its Studio source and time. |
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
15 s, **Insights → Astrikos Studio** in the console should show *Studio: updated …* with the
forecast, surge hours and model cards. A push test should return `{"received":1,"stored":1,…}`,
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
- Konnekt only **pulls** (REST, Postgres, MSSQL, MySQL, Mongo, Influx, Prometheus …). There is no
  API to write measurement values directly and no file upload, so data reaches the measurement store
  only from a URL or database Studio can reach.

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
4. **Scheduled retraining**: a `periodic/erss` trigger that re-exports and retrains, instead of
   running `train-erss-models.mjs` by hand.
