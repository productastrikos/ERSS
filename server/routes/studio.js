/**
 * The Astrikos Studio adapter (ops/studio/README.md).
 *
 * Studio builds dashboards from cards, and each card reads one URL whose JSON must already be
 * in the shape its renderer draws: Metric Multi wants [{title, value, unit, threshold}], the
 * "Metric" charts want {title, kpi[], series[{name, data[]}]}, a table wants rows, a scatterplot
 * map wants [{lat, lng, …}]. These routes are those URLs. Every number comes from the same
 * endpoint the ERSS console reads, fetched here over loopback with the caller's own credentials,
 * so a Studio card and the console can never disagree.
 *
 * Studio's backend sends X-Studio-Key (lib/auth.js), which reads as STUDIO_ACTOR_REF. Read-only.
 */

import { Router } from 'express';
import { wrap, unauthorised } from '../lib/errors.js';
import { env } from '../config/env.js';
import { studioScope } from '../config/studio.js';
import { pocFleet } from '../config/poc.js';
import { pool } from '../lib/db.js';
import { nowMs } from '../lib/clock.js';
import { timingSafeEqual } from 'node:crypto';
import { validateEnvelope, accept, nudgeRules } from '../services/studioBridge.js';
import { demandHistory } from '../services/demandForecast.js';
import { advisoryInputs } from '../services/intelligence.js';
import { pendingFor, INSIGHT_FLOWS } from '../services/studioInsights.js';
import { eventInputs } from '../services/events.js';

const router = Router();

// ── Loopback to the console's own endpoints ──────────────────────────────────

async function api(req, path) {
  const headers = { Accept: 'application/json' };
  for (const h of ['authorization', 'x-studio-key', 'cookie']) if (req.headers[h]) headers[h] = req.headers[h];
  const res = await fetch(`http://127.0.0.1:${env.port}/api${path}`, { headers });
  if (res.status === 401) throw unauthorised('Studio adapter: missing or wrong X-Studio-Key');
  if (!res.ok) throw new Error(`Studio adapter: /api${path} answered ${res.status}`);
  return res.json();
}

// ── Results pushed by Studio (the results contract, services/studioBridge.js) ──

/**
 * POST /api/studio/results — Studio posts what it computed: one envelope, or an array of up
 * to 100. Signed with X-Studio-Push-Key (STUDIO_PUSH_KEY), not the read key, and accepted
 * nowhere else. Registered before the read-key guard below, which it does not pass through.
 */
function pushKeyMatches(req) {
  const expected = env.studio.pushKey;
  const given = req.get('x-studio-push-key');
  if (!expected || !given) return false;
  const a = Buffer.from(given), b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

router.post('/results', wrap(async (req, res) => {
  if (!env.studio.pushKey) return res.status(503).json({ error: { code: 'push_off', message: 'STUDIO_PUSH_KEY is not set on this ERSS server' } });
  if (!pushKeyMatches(req)) throw unauthorised('Missing or wrong X-Studio-Push-Key');
  const list = Array.isArray(req.body) ? req.body : [req.body];
  if (!list.length || list.length > 100) return res.status(422).json({ error: { code: 'validation_failed', message: 'Send 1 to 100 results' } });
  const problems = list.map((e, i) => [i, validateEnvelope(e)]).filter(([, p]) => p);
  if (problems.length) {
    return res.status(422).json({ error: { code: 'validation_failed', message: 'Result did not validate', detail: Object.fromEntries(problems) } });
  }
  let stored = 0;
  for (const e of list) if ((await accept(e, 'push')).stored) stored += 1;
  res.status(stored ? 201 : 200).json({ received: list.length, stored, duplicates: list.length - stored });
}));

/**
 * POST /api/studio/advisories/nudge — the "Send to ERSS" action on the ERSS rules in Studio's
 * Measurement Monitor (ops/studio/build-erss-rules.mjs --nudge). Studio calls it when a rule
 * raises an advisory; ERSS then reads the rules' open findings at once instead of at its next
 * pull. The body is ignored: what ERSS files is what it reads back from Studio. Push key.
 */
router.post('/advisories/nudge', wrap(async (req, res) => {
  if (!env.studio.pushKey) return res.status(503).json({ error: { code: 'push_off', message: 'STUDIO_PUSH_KEY is not set on this ERSS server' } });
  if (!pushKeyMatches(req)) throw unauthorised('Missing or wrong X-Studio-Push-Key');
  res.status(202).json({ queued: nudgeRules(), rule: typeof req.body?.rule_id === 'string' ? req.body.rule_id.slice(0, 40) : null });
}));

router.use((req, _res, next) => (req.user ? next() : next(unauthorised('Studio adapter: missing or wrong X-Studio-Key'))));

// ── Shapes Studio's renderers draw ───────────────────────────────────────────

const GOOD = '#22c55e', WARN = '#f97316', BAD = '#ef4444', INFO = '#3b82f6';
const PRIORITY_COLOUR = { P1: BAD, P2: WARN, P3: '#eab308', P4: INFO };
const STATUS_LABEL = {
  available: 'Available', standby: 'Standby', relocating: 'Relocating', assigned: 'Assigned', responding: 'Responding',
  onScene: 'On scene', transporting: 'Transporting', atHospital: 'At hospital', offDuty: 'Off duty', outOfService: 'Out of service',
};
const minutes = (sec) => (sec == null ? null : Math.round((sec / 60) * 10) / 10);
const ACRONYMS = new Set(['rta', 'als', 'bls', 'ed', 'icu', 'cbrn', 'mci']);
const titleCase = (s) => String(s ?? '').split('_').map((w) => (ACRONYMS.has(w) ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1))).join(' ');
const gstTime = (iso) => new Date(iso).toLocaleTimeString('en-GB', { timeZone: 'Asia/Dubai', hour: '2-digit', minute: '2-digit' });

/** A threshold band list (Studio colours the tile by the band its value falls in). */
const bands = (...b) => b.map(([label, min, max, color, description]) => ({ label, min, max, color, description }));
const higherIsBetter = (target) => bands(['below target', 0, target - 5, BAD, 'Below target'], ['near target', target - 5, target, WARN, 'Close to target'], ['on target', target, 100, GOOD, 'At or above target']);
const lowerIsBetter = (target, cap) => bands(['on target', 0, target, GOOD, 'Within target'], ['late', target, target * 1.5, WARN, 'Over target'], ['critical', target * 1.5, cap, BAD, 'Well over target']);

async function summary(req) {
  return api(req, '/live/summary');
}

function tiles(s) {
  const k = s.kpi;
  const targetMin = minutes(k.targetSec);
  return {
    calls: { title: 'Calls today', value: k.calls, unit: 'calls', description: 'Since midnight GST' },
    within_target: { title: 'Within target', value: k.withinTargetPct, unit: '%', threshold: higherIsBetter(90), description: `Responded within ${targetMin} min` },
    response_p50: { title: 'Median response', value: minutes(k.responseP50Sec), unit: 'min', threshold: lowerIsBetter(targetMin, 30), description: 'Call to first unit on scene' },
    response_p90: { title: '90th percentile response', value: minutes(k.responseP90Sec), unit: 'min', threshold: lowerIsBetter(targetMin * 1.5, 45) },
    acknowledge_p50: { title: 'Crew acknowledge (median)', value: k.acknowledgeP50Sec, unit: 's' },
    units_available: { title: 'Ambulances available', value: s.fleet.available, unit: `of ${s.fleet.total}`, description: `${s.fleet.total - s.fleet.available} committed` },
    active_incidents: { title: 'Active incidents', value: s.active.total, unit: 'open', description: `${s.active.waiting} waiting for a unit` },
    waiting: { title: 'Waiting for a unit', value: s.active.waiting, unit: 'incidents', threshold: bands(['clear', 0, 1, GOOD, 'Nobody waiting'], ['queue', 1, 3, WARN, 'Queue forming'], ['backlog', 3, 50, BAD, 'Backlog']) },
    ai_saved: { title: 'AI dispatch time saved', value: minutes(s.aiDispatch.savedSec), unit: 'min', description: `${s.aiDispatch.dispatches} AI dispatches today` },
  };
}

/** Metric Multi: every headline number in one card. */
router.get('/kpis', wrap(async (req, res) => {
  const t = tiles(await summary(req));
  res.json(['calls', 'within_target', 'response_p50', 'units_available', 'active_incidents', 'ai_saved'].map((k) => t[k]));
}));

/**
 * Metric Basic / Icon / Description: one headline number. The red/amber/green bands come only
 * with ?bands=1: on Studio's light theme a banded tile draws its title in white, unreadable.
 */
router.get('/kpi/:key', wrap(async (req, res) => {
  const t = tiles(await summary(req));
  const tile = t[req.params.key];
  if (!tile) return res.status(404).json({ error: { code: 'not_found', message: `One of: ${Object.keys(t).join(', ')}` } });
  if (req.query.bands !== '1') delete tile.threshold;
  res.json(tile);
}));

/** Metric Doughnut: the fleet by status. */
router.get('/fleet', wrap(async (req, res) => {
  const s = await summary(req);
  const data = Object.entries(STATUS_LABEL).map(([k, name]) => ({ name, value: s.fleet[k] ?? 0 })).filter((d) => d.value > 0);
  res.json({
    title: 'Fleet status',
    kpi: [{ name: 'Available', value: s.fleet.available, unit: `of ${s.fleet.total}` }],
    series: [{ name: 'Ambulances', data }],
  });
}));

/** Metric Bar: open incidents by priority. */
router.get('/active', wrap(async (req, res) => {
  const s = await summary(req);
  res.json({
    title: 'Open incidents by priority',
    kpi: [{ name: 'Open', value: s.active.total, unit: 'incidents' }, { name: 'Waiting', value: s.active.waiting, unit: 'incidents' }],
    series: [{ name: 'Open incidents', data: ['P1', 'P2', 'P3', 'P4'].map((p) => ({ time: p, name: p, value: s.active[p], color: PRIORITY_COLOUR[p] })) }],
  });
}));

/** Metric Line: today's median response by hour (GST). */
router.get('/response-trend', wrap(async (req, res) => {
  const s = await summary(req);
  res.json({
    title: 'Median response today, by hour',
    kpi: [{ name: 'Median today', value: minutes(s.kpi.responseP50Sec), unit: 'min' }, { name: 'Target', value: minutes(s.kpi.targetSec), unit: 'min' }],
    series: [{ name: 'Median response (min)', data: s.trend.map((r) => ({ time: `${String(r.hour).padStart(2, '0')}:00`, value: minutes(r.p50Sec) })) }],
  });
}));

/** Metric Line: calls per day, last N days. */
router.get('/daily', wrap(async (req, res) => {
  const days = Math.min(Math.max(Number(req.query.days) || 30, 7), 365);
  const d = await api(req, `/insights/daily?days=${days}`);
  const total = d.series.reduce((n, r) => n + (r.calls ?? 0), 0);
  res.json({
    title: `Calls per day, last ${days} days`,
    kpi: [{ name: 'Calls', value: total, unit: `in ${days} days` }, { name: 'Daily average', value: Math.round(total / Math.max(d.series.length, 1)), unit: 'calls' }],
    series: [
      { name: 'Calls', data: d.series.map((r) => ({ time: r.day, value: r.calls })) },
      { name: 'P1', data: d.series.map((r) => ({ time: r.day, value: r.p1 })) },
    ],
  });
}));

/** Metric Pie: call types, last 90 days. */
router.get('/call-types', wrap(async (req, res) => {
  const d = await api(req, '/insights/call-types?days=90&limit=8');
  res.json({
    title: 'Call types, last 90 days',
    kpi: [{ name: 'Calls', value: d.total, unit: 'in 90 days' }],
    series: [{ name: 'Calls', data: d.top.map((t) => ({ name: titleCase(t.kind), value: t.calls })) }],
  });
}));

/** Table: hospital emergency departments, busiest first. */
router.get('/hospitals', wrap(async (req, res) => {
  const s = await summary(req);
  res.json(s.hospitals.map((h) => ({
    Hospital: h.name,
    'ED beds': h.edBeds,
    Occupied: h.edOccupied,
    'Occupancy %': h.occupancyPct,
    Inbound: h.inbound,
    Diversion: h.onDiversion ? 'Yes' : 'No',
  })));
}));

/** Table: the live event feed, newest first. */
router.get('/feed', wrap(async (req, res) => {
  const rows = await api(req, '/feed?limit=40');
  res.json(rows.map((r) => ({
    Time: gstTime(r.ts), Incident: r.incidentRef, Priority: r.priority, Event: r.label, Type: titleCase(r.kind), Zone: r.zoneName,
  })));
}));

// Map points. Studio rounds numbers to two decimals (~1 km), fine for a city-wide view.
router.get('/map/units', wrap(async (req, res) => {
  const units = await api(req, '/units');
  res.json(units.filter((u) => u.lat != null).map((u) => ({
    lat: u.lat, lng: u.lng, name: u.callsign ?? u.ref, ref: u.ref, kind: u.kind, status: titleCase(u.status), station: u.homeStationName,
  })));
}));

router.get('/map/stations', wrap(async (req, res) => {
  const stations = await api(req, '/stations?agency=DCAS');
  res.json(stations.map((s) => ({ lat: s.lat, lng: s.lng, name: s.name, ref: s.ref, bays: s.bays })));
}));

router.get('/map/hospitals', wrap(async (req, res) => {
  const hospitals = await api(req, '/hospitals');
  res.json(hospitals.map((h) => ({
    lat: h.lat, lng: h.lng, name: h.name, ref: h.ref, edLoadPct: h.edLoadPct, onDiversion: h.onDiversion ? 'Yes' : 'No',
  })));
}));

// ── Time series for Studio's Konnekt (the platform side does the analytics) ───

/**
 * Hourly measurements per zone, hospital and ambulance, as Konnekt's REST connector reads
 * them: `{data: [{ts, key, value}], page, page_size, total}`, key `<ref>.<Measurement>`
 * (config/studio.js). Studio stores them against its ERSS assets; its KPIs and ML models
 * run on that store, not here.
 *
 *   ?since=ISO   incremental pulls (Konnekt passes the last timestamp it holds);
 *                absent = the last `backfillDays`.
 *   ?until=ISO   default now.  ?page / ?page_size  default 1 / 5000, max 20000.
 *
 * Hours with no calls are sent as 0 for counts, so a forecast sees quiet hours; response
 * time and %-within-target are only sent for hours that had calls.
 */
const TS_SQL = `
WITH hours AS (
  SELECT generate_series(date_trunc('hour', $1::timestamptz, 'UTC'), date_trunc('hour', $2::timestamptz, 'UTC') - interval '1 hour', interval '1 hour') AS ts
),
r AS (
  SELECT v.* FROM v_incident_response v
   WHERE v.reported_at >= $1 AND v.reported_at < $2
     AND NOT EXISTS (SELECT 1 FROM incidents x WHERE x.id = v.id AND x.is_resting)
),
zone_list AS (SELECT unnest($3::text[]) AS ref),
zone_hour AS (
  SELECT date_trunc('hour', r.reported_at, 'UTC') AS ts, z.ref,
         COUNT(*)::int AS calls,
         COUNT(*) FILTER (WHERE r.priority = 'P1')::int AS p1,
         percentile_cont(0.5) WITHIN GROUP (ORDER BY r.response_sec) AS p50,
         100.0 * AVG(r.within_target::int) AS wtp
    FROM r JOIN zone_list z ON r.zone_ref = z.ref OR r.zone_ref LIKE z.ref || '-%'
   GROUP BY 1, 2
),
hosp_hour AS (
  SELECT date_trunc('hour', r.reported_at, 'UTC') AS ts, h.ref, COUNT(*)::int AS n
    FROM r JOIN hospitals h ON h.id = r.hospital_id GROUP BY 1, 2
),
unit_hour AS (
  SELECT date_trunc('hour', r.reported_at, 'UTC') AS ts, r.unit_ref AS ref, COUNT(*)::int AS n
    FROM r WHERE r.unit_ref = ANY($4::text[]) GROUP BY 1, 2
),
rows AS (
  SELECT h.ts, z.ref || '.Calls' AS key, COALESCE(zh.calls, 0)::float8 AS value
    FROM hours h CROSS JOIN zone_list z LEFT JOIN zone_hour zh ON zh.ts = h.ts AND zh.ref = z.ref
  UNION ALL
  SELECT h.ts, z.ref || '.P1Calls', COALESCE(zh.p1, 0)::float8
    FROM hours h CROSS JOIN zone_list z LEFT JOIN zone_hour zh ON zh.ts = h.ts AND zh.ref = z.ref
  UNION ALL
  SELECT ts, ref || '.ResponseP50Sec', round(p50)::float8 FROM zone_hour WHERE p50 IS NOT NULL
  UNION ALL
  SELECT ts, ref || '.WithinTargetPct', round(wtp::numeric, 1)::float8 FROM zone_hour WHERE wtp IS NOT NULL
  UNION ALL
  SELECT h.ts, hs.ref || '.EdArrivals', COALESCE(hh.n, 0)::float8
    FROM hours h CROSS JOIN hospitals hs LEFT JOIN hosp_hour hh ON hh.ts = h.ts AND hh.ref = hs.ref
  UNION ALL
  SELECT h.ts, u || '.Missions', COALESCE(uh.n, 0)::float8
    FROM hours h CROSS JOIN unnest($4::text[]) AS u LEFT JOIN unit_hour uh ON uh.ts = h.ts AND uh.ref = u
  UNION ALL
  -- ED occupancy has no history in ERSS: the live value, stamped with the current hour.
  SELECT date_trunc('hour', $2::timestamptz, 'UTC') - interval '1 hour', ref || '.EdOccupancyPct', round(occupancy_pct::numeric, 1)::float8
    FROM v_hospital_load WHERE occupancy_pct IS NOT NULL AND $2::timestamptz >= now() - interval '2 hours'
)
SELECT ts, key, value, COUNT(*) OVER () AS total FROM rows ORDER BY ts, key LIMIT $5 OFFSET $6`;

router.get('/timeseries', wrap(async (req, res) => {
  const until = req.query.until ? new Date(req.query.until) : new Date(nowMs());
  const since = req.query.since ? new Date(req.query.since) : new Date(until.getTime() - studioScope.backfillDays * 86_400_000);
  if (Number.isNaN(until.getTime()) || Number.isNaN(since.getTime()) || since >= until) {
    return res.status(400).json({ error: { code: 'validation_failed', message: 'since/until must be ISO times with since < until' } });
  }
  const pageSize = Math.min(Math.max(Number(req.query.page_size) || 5000, 1), 20000);
  const page = Math.max(Number(req.query.page) || 1, 1);
  const fleet = pocFleet() ?? [];
  const { rows } = await pool.query(TS_SQL, [
    since.toISOString(), until.toISOString(), studioScope.zones.map((z) => z.ref), fleet, pageSize, (page - 1) * pageSize,
  ]);
  res.json({
    data: rows.map((r) => ({ ts: new Date(r.ts).toISOString(), key: r.key, value: r.value })),
    page, page_size: pageSize, total: rows[0] ? Number(rows[0].total) : 0,
  });
}));

// ── Incident records for Studio's incident flow ──────────────────────────────

/**
 * One row per incident, with what Studio's models and flows need and nothing personal: no
 * caller, phone, patient or free text. Studio pulls it every few minutes and keeps its own
 * copy, keyed by ref, so a row sent twice replaces itself.
 *
 *   ?since=ISO   rows whose latest stage time (report, dispatch, on scene, close) is at or
 *                after it — Studio passes back the `next_since` of its last pull. Absent =
 *                the last `backfillDays`.
 *   ?limit       default 2000, max 10000. More rows than that → pull again from next_since.
 */
const INCIDENT_SQL = `
SELECT v.ref, v.priority, v.kind, v.state, v.outcome, v.source,
       v.zone_ref, v.zone_class, v.unit_ref, v.unit_kind, h.ref AS hospital_ref,
       v.reported_at, i.dispatched_at, i.first_onscene_at, i.closed_at,
       v.gst_hour AS hour, v.gst_dow AS weekday,
       v.call_handling_sec, v.dispatch_sec, v.acknowledge_sec, v.turnout_sec, v.travel_sec, v.response_sec, v.vrt_sec,
       v.route_proposed_sec AS route_eta_sec, v.within_target,
       GREATEST(v.reported_at, i.dispatched_at, i.first_onscene_at, i.closed_at) AS changed_at
  FROM v_incident_response v
  JOIN incidents i ON i.id = v.id
  LEFT JOIN hospitals h ON h.id = v.hospital_id
 WHERE NOT i.is_resting
   AND GREATEST(v.reported_at, i.dispatched_at, i.first_onscene_at, i.closed_at) >= $1
 ORDER BY changed_at, v.ref
 LIMIT $2`;

router.get('/incidents', wrap(async (req, res) => {
  const since = req.query.since ? new Date(req.query.since) : new Date(nowMs() - studioScope.backfillDays * 86_400_000);
  if (Number.isNaN(since.getTime())) {
    return res.status(400).json({ error: { code: 'validation_failed', message: 'since must be an ISO time' } });
  }
  const limit = Math.min(Math.max(Number(req.query.limit) || 2000, 1), 10000);
  const { rows } = await pool.query(INCIDENT_SQL, [since.toISOString(), limit]);
  const iso = (d) => (d ? new Date(d).toISOString() : null);
  res.json({
    data: rows.map((r) => ({
      ...r, reported_at: iso(r.reported_at), dispatched_at: iso(r.dispatched_at), first_onscene_at: iso(r.first_onscene_at),
      closed_at: iso(r.closed_at), changed_at: iso(r.changed_at),
    })),
    count: rows.length,
    next_since: rows.length ? iso(rows.at(-1).changed_at) : since.toISOString(),
    more: rows.length === limit,
  });
}));

/**
 * What Studio's "ERSS · Demand forecast" flow runs ERSS's demand model on: seeded calls per
 * community per hour over the lookback, with the model's settings and the run's bounds.
 * counts = [communityIndex, epochHour, calls] for every non-empty hour.
 */
router.get('/demand-history', wrap(async (_req, res) => {
  res.json(await demandHistory());
}));

/**
 * What a Studio page flow should compute now (flows/erss/erss_<flow>): the requests a console
 * is waiting on, then the views opened in the last hours. Each item is { key, endpoint,
 * params: { knobs, filters }, waiting }; the flow posts each answer to /results as type
 * 'insight' under the same key.
 */
router.get('/insight-requests', wrap(async (req, res) => {
  const flows = new Set(Object.values(INSIGHT_FLOWS));
  const flow = String(req.query.flow ?? '');
  if (!flows.has(flow)) return res.status(422).json({ error: { code: 'validation_failed', message: `flow must be one of: ${[...flows].join(', ')}` } });
  res.json({ flow, requests: await pendingFor(flow, req.query.limit) });
}));

/**
 * What Studio's "ERSS · Events" flow plans an event with that is not in the database: the
 * event's permit facts and the hospitals (services/events.js → eventInputs).
 */
router.get('/event-inputs', wrap(async (req, res) => {
  const out = eventInputs(String(req.query.ref ?? ''));
  if (!out) return res.status(404).json({ error: { code: 'not_found', message: 'No event with that reference' } });
  res.json(out);
}));

/** What Studio's "ERSS · Advisories" flow runs the equity, coverage and pre-empt detectors on. */
router.get('/advisory-inputs', wrap(async (_req, res) => {
  res.json(await advisoryInputs());
}));

/** The entities and measurement keys the time series uses (the Studio builder reads this too). */
router.get('/scope', wrap(async (_req, res) => {
  const { rows: hospitals } = await pool.query('SELECT ref, name, ed_beds, ST_Y(geom::geometry) AS lat, ST_X(geom::geometry) AS lng FROM hospitals ORDER BY ref');
  res.json({ ...studioScope, hospitals, fleet: pocFleet() ?? [] });
}));

/** What this adapter serves, for ops/studio/push-erss-to-studio.mjs and anyone checking. */
router.get('/', (_req, res) => {
  res.json({
    adapter: 'erss-studio', version: 1,
    endpoints: ['/kpis', '/kpi/:key', '/fleet', '/active', '/response-trend', '/daily', '/call-types', '/hospitals', '/feed', '/map/units', '/map/stations', '/map/hospitals', '/timeseries', '/incidents', '/demand-history', '/advisory-inputs', '/insight-requests', '/event-inputs', '/scope'],
    push: 'POST /results, POST /advisories/nudge (X-Studio-Push-Key)',
  });
});

export default router;
