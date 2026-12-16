/**
 * The console's analytic pages, computed by Astrikos Studio: Insights (Overview, Radial search,
 * Comparison, Call centre, Performance), the Dashboard's hour profile, the Events plans and the
 * AI advisory's past incidents.
 *
 * Each page has a flow in Studio (flows/erss/erss_<page>, see FLOWS) that runs ERSS's own
 * aggregates, forecasts and planners (ops/studio/flows/*.py, line-for-line ports of the ERSS
 * services) on the ERSS database through a read-only account, and posts each answer back as a
 * result of type 'insight'. Every page request goes through `serve()`:
 *
 *   1. Studio already answered this exact request (same endpoint, knobs and filters) within
 *      the last 10 minutes → that answer, labelled with the Studio flow and its time.
 *   2. Otherwise the request is queued for Studio and its flow is started now. While the
 *      flow is alive (it answered something in the last 30 minutes) the page waits up to
 *      STUDIO_INSIGHT_WAIT_MS (8 s) for Studio's answer.
 *   3. No answer in time, or Studio not running → ERSS computes it itself, as it always did,
 *      labelled "ERSS fallback" with the reason. Studio's answer, when it lands, serves the
 *      next request.
 *
 * The queue is also what the flows refresh on their schedule: every request a console made
 * in the last six hours, so the views people actually open are always ready in Studio.
 */

import { createHash } from 'node:crypto';
import { pool } from '../lib/db.js';
import { env } from '../config/env.js';
import { logger } from '../lib/logger.js';
import { nowMs } from '../lib/clock.js';
import { flowLink, latestOne, registerSink, studioEvents, triggerFlow } from './studioBridge.js';
import { modeOf, note } from './analyticsSource.js';

/** The page flows: the Studio flow's name (flows/erss/<name>) and title, per flow key. */
export const FLOWS = {
  overview: { name: 'erss_overview', title: 'ERSS · Overview' },
  performance: { name: 'erss_performance', title: 'ERSS · Performance' },
  comparison: { name: 'erss_comparison', title: 'ERSS · Comparison' },
  callcentre: { name: 'erss_call_centre', title: 'ERSS · Call centre' },
  radial: { name: 'erss_radial_search', title: 'ERSS · Radial search' },
  events: { name: 'erss_events', title: 'ERSS · Events' },
  advisory: { name: 'erss_ai_advisory', title: 'ERSS · AI advisory' },
};

/** Which Studio flow answers each endpoint. */
export const INSIGHT_FLOWS = {
  almanac: 'overview',
  monthly: 'overview',
  daily: 'overview',
  'call-types': 'overview',
  performance: 'performance',
  'eta-accuracy': 'performance',
  compare: 'comparison',
  'call-centre': 'callcentre',
  radial: 'radial',
  geo: 'radial',
  'event-plan': 'events',
  'advisory-past': 'advisory',
  'advisory-retro': 'advisory',
};
export const FLOW_TITLES = Object.fromEntries(Object.entries(FLOWS).map(([k, f]) => [k, f.title]));
export const flowPath = (flow) => `flows/erss/${FLOWS[flow].name}`;
const featureOf = (flow) => `insights.${flow}`;

const FRESH_SEC = 10 * 60;      // an answer this old is still served
const ALIVE_SEC = 30 * 60;      // a flow that answered within this is worth waiting for
const KEEP_HOURS = 6;           // requests the flows keep refreshed on their schedule
const TRIGGER_GAP_MS = 2_000;   // one start per flow per burst of requests

/** One request's identity: the endpoint plus its knobs and filters, in a stable order. */
const stable = (v) => (Array.isArray(v) ? v.map(stable)
  : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => [k, stable(v[k])]))
    : v);
export function requestKey(endpoint, knobs, filters) {
  const h = createHash('sha256').update(JSON.stringify(stable({ knobs, filters }))).digest('hex').slice(0, 24);
  return `insight:${endpoint}:${h}`;
}

// ── The queue ────────────────────────────────────────────────────────────────

let table = null;
function ensureTable() {
  table ??= pool.query(`
    CREATE TABLE IF NOT EXISTS studio_requests (
      key           text PRIMARY KEY,
      flow          text NOT NULL,
      endpoint      text NOT NULL,
      params        jsonb NOT NULL,
      first_at      timestamptz NOT NULL DEFAULT now(),
      last_at       timestamptz NOT NULL DEFAULT now(),
      hits          integer NOT NULL DEFAULT 1,
      waiting_since timestamptz)`)
    .then(() => pool.query('CREATE INDEX IF NOT EXISTS studio_requests_flow_idx ON studio_requests (flow, last_at DESC)'))
    .then(() => true)
    .catch((err) => { table = null; throw err; });
  return table;
}

async function remember(key, flow, endpoint, params, waiting) {
  await ensureTable();
  await pool.query(
    `INSERT INTO studio_requests (key, flow, endpoint, params, waiting_since)
     VALUES ($1, $2, $3, $4, CASE WHEN $5 THEN now() END)
     ON CONFLICT (key) DO UPDATE SET last_at = now(), hits = studio_requests.hits + 1,
       waiting_since = CASE WHEN $5 THEN now() ELSE studio_requests.waiting_since END`,
    [key, flow, endpoint, JSON.stringify(params), waiting],
  );
}

/**
 * What a flow should compute now (GET /api/studio/insight-requests): requests a console is
 * waiting on first, then the views opened in the last hours whose answer is over 5 minutes old.
 */
export async function pendingFor(flow, limit = 40) {
  await ensureTable();
  const { rows } = await pool.query(
    `SELECT q.key, q.endpoint, q.params,
            (q.waiting_since IS NOT NULL AND q.waiting_since > now() - interval '2 minutes') AS waiting
       FROM studio_requests q
      WHERE q.flow = $1 AND q.last_at > now() - ($2 || ' hours')::interval
        AND NOT EXISTS (
          SELECT 1 FROM studio_results s
           WHERE s.type = 'insight' AND s.key = q.key
             AND s.computed_at > now() - interval '5 minutes'
             AND (q.waiting_since IS NULL OR s.computed_at >= q.waiting_since))
      ORDER BY waiting DESC, q.hits DESC, q.last_at DESC
      LIMIT $3`,
    [flow, String(KEEP_HOURS), Math.min(Math.max(Number(limit) || 40, 1), 100)],
  );
  return rows;
}

// ── Studio's answers ─────────────────────────────────────────────────────────

const lastAnswer = new Map();   // flow → ms of its latest answer

/** Each answer replaces the one before for its request: only the newest is ever served. */
registerSink((e) => e.type === 'insight', async (e) => {
  const flow = e.source?.flow ?? INSIGHT_FLOWS[e.payload?.endpoint];
  if (flow) {
    lastAnswer.set(flow, Math.max(lastAnswer.get(flow) ?? 0, Date.parse(e.computed_at)));
    if (modeOf(featureOf(flow)) !== 'local') note(featureOf(flow), 'studio', null, e.computed_at);
  }
  await pool.query(`DELETE FROM studio_results WHERE type = 'insight' AND key = $1 AND computed_at < $2`, [e.key, e.computed_at]);
  await ensureTable();
  await pool.query(`UPDATE studio_requests SET waiting_since = NULL WHERE key = $1 AND waiting_since <= $2`, [e.key, e.computed_at]);
  return { store: true };
});

async function alive(flow) {
  if (!lastAnswer.has(flow)) {
    const { rows } = await pool.query(
      `SELECT max(computed_at) AS at FROM studio_results WHERE type = 'insight' AND source->>'flow' = $1`, [flow],
    ).catch(() => ({ rows: [] }));
    lastAnswer.set(flow, rows[0]?.at ? new Date(rows[0].at).getTime() : 0);
  }
  return nowMs() - lastAnswer.get(flow) < ALIVE_SEC * 1000;
}

const lastTrigger = new Map();   // flow → { at, started: Promise<boolean> }
function start(flow) {
  const last = lastTrigger.get(flow);
  if (last && nowMs() - last.at < TRIGGER_GAP_MS) return last.started;
  const started = triggerFlow(flowPath(flow)).catch((err) => {
    logger.warn({ flow, err: err.message }, '[studio-insights] could not start the Studio flow');
    return false;
  });
  lastTrigger.set(flow, { at: nowMs(), started });
  return started;
}

/** Resolves with Studio's answer for `key`, or null after `ms`. */
function waitFor(key, ms) {
  return new Promise((resolve) => {
    const done = (v) => { clearTimeout(timer); studioEvents.off('result', on); resolve(v); };
    const on = ({ type, key: k }) => {
      if (type !== 'insight' || k !== key) return;
      latestOne('insight', key).then(done, () => done(null));
    };
    const timer = setTimeout(() => done(null), ms);
    studioEvents.on('result', on);
  });
}

const ageSec = (r) => (nowMs() - new Date(r.computedAt).getTime()) / 1000;
const fromStudio = (flow, r) => (r.payload.body == null ? null : {
  ...r.payload.body,
  provenance: {
    source: 'studio', name: r.source?.name ?? FLOW_TITLES[flow], computedAt: r.computedAt, via: r.via,
    flow: flowPath(flow), link: flowLink(flowPath(flow)), ms: r.source?.ms ?? null,
  },
});

/**
 * One page request: Studio's answer when it has (or can quickly make) one, else ERSS's own.
 * @param {string} endpoint   an INSIGHT_FLOWS key
 * @param {object} knobs      the endpoint's own parameters, as the route parsed them
 * @param {object} filters    the universal filter, as lib/filters.js parsed it
 * @param {() => Promise<object>} local  ERSS's own calculation
 */
export async function serve(endpoint, knobs, filters, local) {
  const flow = INSIGHT_FLOWS[endpoint];
  const feature = featureOf(flow);
  const mode = modeOf(feature);
  if (mode === 'local') {
    note(feature, 'erss', 'local-mode');
    return withProvenance(await local(), { source: 'erss', reason: 'local-mode' });
  }

  const key = requestKey(endpoint, knobs, filters);
  const held = await latestOne('insight', key).catch(() => null);
  if (held && (mode === 'studio' || ageSec(held) <= FRESH_SEC)) {
    remember(key, flow, endpoint, { knobs, filters }, false).catch(() => {});
    note(feature, 'studio', null, held.computedAt);
    return fromStudio(flow, held);
  }

  // Not held, or out of date: queue it for Studio and start the flow.
  const waiting = await alive(flow);
  await remember(key, flow, endpoint, { knobs, filters }, true).catch((err) => logger.warn({ err: err.message }, '[studio-insights] queue'));
  const started = await start(flow);
  let reason;
  if (waiting && started) {
    const got = await waitFor(key, env.studio.insightWaitMs);
    if (got) {
      note(feature, 'studio', null, got.computedAt);
      return fromStudio(flow, got);
    }
    reason = 'studio-slow';
  } else {
    reason = held ? 'studio-stale' : started ? 'studio-not-running' : 'no-studio-result';
  }
  note(feature, 'erss', reason);
  return withProvenance(await local(), {
    source: 'erss', reason, studioAt: held?.computedAt ?? null, name: FLOW_TITLES[flow], flow: flowPath(flow), link: flowLink(flowPath(flow)),
  });
}

/** "Not found" (an unknown event or incident) stays null, whoever answered. */
const withProvenance = (body, provenance) => (body == null ? null : { ...body, provenance });

/** The page flows' queue, for the status page: per flow, what is waiting and what was asked lately. */
export async function queueStats() {
  await ensureTable();
  const { rows } = await pool.query(
    `SELECT flow, COUNT(*)::int AS requests,
            COUNT(*) FILTER (WHERE last_at > now() - interval '${KEEP_HOURS} hours')::int AS active,
            COUNT(*) FILTER (WHERE waiting_since > now() - interval '2 minutes')::int AS waiting,
            SUM(hits)::int AS hits, max(last_at) AS last_asked
       FROM studio_requests GROUP BY flow`);
  const answers = await pool.query(
    `SELECT source->>'flow' AS flow, COUNT(*)::int AS answers, max(computed_at) AS last_answer,
            percentile_cont(0.5) WITHIN GROUP (ORDER BY (source->>'ms')::int) AS ms_p50
       FROM studio_results WHERE type = 'insight' GROUP BY 1`).catch(() => ({ rows: [] }));
  const byFlow = Object.fromEntries(rows.map((r) => [r.flow, r]));
  const ans = Object.fromEntries(answers.rows.map((r) => [r.flow, r]));
  return Object.entries(FLOWS).map(([flow, f]) => ({
    flow, name: f.name, title: f.title, path: flowPath(flow), link: flowLink(flowPath(flow)),
    feature: featureOf(flow), mode: modeOf(featureOf(flow)),
    endpoints: Object.entries(INSIGHT_FLOWS).filter(([, v]) => v === flow).map(([k]) => k),
    requests: byFlow[flow]?.requests ?? 0, active: byFlow[flow]?.active ?? 0, waiting: byFlow[flow]?.waiting ?? 0,
    hits: byFlow[flow]?.hits ?? 0, lastAsked: byFlow[flow]?.last_asked ?? null,
    answers: ans[flow]?.answers ?? 0, lastAnswer: ans[flow]?.last_answer ?? null,
    msP50: ans[flow]?.ms_p50 != null ? Math.round(ans[flow].ms_p50) : null,
  }));
}

/** Housekeeping: requests nobody has made for a week go. */
export function startStudioInsights() {
  ensureTable().catch((err) => logger.warn({ err: err.message }, '[studio-insights] studio_requests unavailable'));
  setInterval(() => {
    pool.query(`DELETE FROM studio_requests WHERE last_at < now() - interval '7 days'`).catch(() => {});
  }, 3_600_000).unref?.();
}
