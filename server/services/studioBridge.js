/**
 * The Studio bridge — ERSS's side of the results contract with Astrikos Studio
 * (docs: "ERSS and Astrikos Studio: target architecture"; ops/studio/README.md).
 *
 * Studio computes; ERSS stores and shows. Every result Studio produces reaches the console
 * through here, by one of two roads, in one message shape:
 *
 *   push  Studio posts { type, key, computed_at, valid_until?, source, payload } to
 *         POST /api/studio/results (routes/studio.js) with X-Studio-Push-Key.
 *   pull  every STUDIO_PULL_SEC this signs in to Studio and reads what Studio holds: the
 *         ERSS KPIs (kpi/erss), the ERSS ML models and their scores, the demand forecast
 *         and the surge scores — both produced by Studio's models, here only requested.
 *
 * Results land in `studio_results`, one row per (type, key, computed_at): a repeat replaces
 * the row rather than adding one, so a push and a pull never double up and an hourly result
 * stays current within its hour. Each new or changed result is announced to open consoles
 * as `studio:result`. Nothing in operations depends on this: with Studio
 * unreachable the console shows the last result, marked stale once past `valid_until`.
 */

import { pool, many } from '../lib/db.js';
import { env } from '../config/env.js';
import { studioScope } from '../config/studio.js';
import { logger } from '../lib/logger.js';
import { nowMs } from '../lib/clock.js';
import { emitTo, room } from '../realtime/index.js';
import { EventEmitter } from 'node:events';

/** 'result' ({ type, key, computedAt }) for every new or changed result — services/analyticsSource.js listens. */
export const studioEvents = new EventEmitter();
studioEvents.setMaxListeners(50);

// ── The contract ─────────────────────────────────────────────────────────────

/** Every result type Studio may send. A new type is added here and in the console. */
export const RESULT_TYPES = new Set([
  'kpi.value', 'forecast', 'anomaly', 'advisory', 'alert', 'cluster', 'foresight',
  'coverage', 'report', 'parameters', 'model', 'prediction',
  // A console page's answer to one request (services/studioInsights.js): the whole response body.
  'insight',
]);
const MAX_BYTES = 256 * 1024;
// A page answer is a whole response body: the radial search's demand surface (every call of a
// year on a fine grid, with its 24 hours) runs to around a megabyte. The flow sends a large one
// on its own and leaves anything over ~1.8 MB to ERSS (express takes 2 MB a request).
const MAX_BYTES_BY_TYPE = { insight: 1900 * 1024 };

const isTime = (v) => typeof v === 'string' && !Number.isNaN(Date.parse(v));

/** @returns {string | null} what is wrong with an envelope, or null when it is valid. */
export function validateEnvelope(e) {
  if (!e || typeof e !== 'object' || Array.isArray(e)) return 'the body must be a JSON object';
  if (!RESULT_TYPES.has(e.type)) return `type must be one of: ${[...RESULT_TYPES].join(', ')}`;
  if (typeof e.key !== 'string' || !e.key.trim() || e.key.length > 200) return 'key must be a string of 1–200 characters';
  if (!isTime(e.computed_at)) return 'computed_at must be an ISO time';
  if (e.valid_until != null && !isTime(e.valid_until)) return 'valid_until must be an ISO time when given';
  if (e.source != null && (typeof e.source !== 'object' || Array.isArray(e.source))) return 'source must be an object when given';
  if (e.payload == null || typeof e.payload !== 'object') return 'payload must be an object or an array';
  const max = MAX_BYTES_BY_TYPE[e.type] ?? MAX_BYTES;
  if (Buffer.byteLength(JSON.stringify(e)) > max) return `the result is larger than ${max / 1024} KB`;
  return null;
}

// ── Storage ──────────────────────────────────────────────────────────────────

let table = null;
/** Created on first use, so an existing deployment needs no schema run (db/schema.sql has it too). */
function ensureTable() {
  table ??= pool.query(`
    CREATE TABLE IF NOT EXISTS studio_results (
      id          bigserial PRIMARY KEY,
      type        text NOT NULL,
      key         text NOT NULL,
      computed_at timestamptz NOT NULL,
      valid_until timestamptz,
      source      jsonb NOT NULL DEFAULT '{}',
      payload     jsonb NOT NULL,
      via         text NOT NULL,
      received_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (type, key, computed_at))`)
    .then(() => true)
    .catch((err) => { table = null; throw err; });
  return table;
}

// ── Sinks: results that belong in an ERSS table rather than in studio_results ──

/**
 * Some results are rows of an existing ERSS table — Studio's demand forecast is the
 * `demand_forecast` rows every demand panel already reads, Studio's advisories are rows
 * of `advisories`. A sink claims such a result and writes it where it belongs; it returns
 * { store: false } to keep it out of studio_results (each forecast batch is ~100 results
 * an hour), or { store: true } to keep it as well (a batch's completion marker).
 */
const sinks = [];
export function registerSink(match, handler) { sinks.push({ match, handler }); }

/** The newest result per (type, key), held in memory: the console asks on every refresh. */
const latestCache = new Map();
const cacheKey = (type, key) => `${type}\u0000${key}`;

/**
 * Stores one result. `via` = push | pull. A result with the same (type, key, computed_at) as
 * one already held replaces it — a correction, or an hourly result refreshed within its hour —
 * and counts as stored only when its content changed. Returns { stored }.
 */
export async function accept(e, via) {
  await ensureTable();
  const sink = sinks.find((k) => k.match(e));
  if (sink) {
    const { store } = await sink.handler(e, via);
    if (!store) {
      studioEvents.emit('result', { type: e.type, key: e.key, computedAt: e.computed_at, via });
      return { stored: true };
    }
  }
  const { rows } = await pool.query(
    `INSERT INTO studio_results (type, key, computed_at, valid_until, source, payload, via)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (type, key, computed_at) DO UPDATE
        SET valid_until = EXCLUDED.valid_until, source = EXCLUDED.source, payload = EXCLUDED.payload,
            via = EXCLUDED.via, received_at = now()
      WHERE studio_results.payload IS DISTINCT FROM EXCLUDED.payload
         OR studio_results.valid_until IS DISTINCT FROM EXCLUDED.valid_until
     RETURNING *`,
    [e.type, e.key.trim(), e.computed_at, e.valid_until ?? null, JSON.stringify(e.source ?? {}), JSON.stringify(e.payload), via],
  );
  const stored = rows.length > 0;
  if (stored) {
    const row = shape(rows[0]);
    const held = latestCache.get(cacheKey(row.type, row.key));
    if (!held || held.computedAt <= row.computedAt) latestCache.set(cacheKey(row.type, row.key), row);
    emitTo(room.consoleFleet, 'studio:result', { type: e.type, key: e.key, computedAt: e.computed_at });
    studioEvents.emit('result', { type: e.type, key: e.key, computedAt: e.computed_at, via });
  }
  return { stored };
}

/** The newest result for one (type, key), or null. Read from memory after the first ask. */
export async function latestOne(type, key) {
  const k = cacheKey(type, key);
  if (latestCache.has(k)) {
    const r = latestCache.get(k);
    return r && { ...r, stale: r.validUntil ? new Date(r.validUntil).getTime() < nowMs() : false };
  }
  await ensureTable();
  const rows = await many('SELECT * FROM studio_results WHERE type = $1 AND key = $2 ORDER BY computed_at DESC LIMIT 1', [type, key]);
  const r = rows[0] ? shape(rows[0]) : null;
  latestCache.set(k, r);
  return r;
}

const shape = (r) => ({
  type: r.type, key: r.key,
  computedAt: new Date(r.computed_at).toISOString(),
  validUntil: r.valid_until ? new Date(r.valid_until).toISOString() : null,
  stale: r.valid_until ? new Date(r.valid_until).getTime() < nowMs() : false,
  source: r.source, payload: r.payload, via: r.via,
  receivedAt: new Date(r.received_at).toISOString(),
});

/** The newest result per (type, key), optionally of the given types only. */
export async function latest(types = null) {
  await ensureTable();
  // Page answers ('insight', one per filter) and per-incident predictions ('prediction') are
  // many and large: read them by key, not in the default listing.
  const rows = await many(
    `SELECT DISTINCT ON (type, key) * FROM studio_results
      WHERE ($1::text[] IS NULL OR type = ANY($1)) AND ($1::text[] IS NOT NULL OR type NOT IN ('insight', 'prediction'))
      ORDER BY type, key, computed_at DESC`,
    [types],
  );
  return rows.map(shape);
}

/** Earlier results for one key, newest first — for charts and after-action reviews. */
export async function history(type, key, limit = 48) {
  await ensureTable();
  const rows = await many(
    'SELECT * FROM studio_results WHERE type = $1 AND key = $2 ORDER BY computed_at DESC LIMIT $3',
    [type, key, Math.min(Math.max(limit, 1), 500)],
  );
  return rows.map(shape);
}

// ── Studio client (session + CSRF, the way Studio's own web app signs in) ────

class StudioClient {
  constructor() { this.cookies = new Map(); this.signedIn = false; }

  keep(res) {
    for (const c of res.headers.getSetCookie?.() ?? []) {
      const [pair] = c.split(';');
      const i = pair.indexOf('=');
      this.cookies.set(pair.slice(0, i).trim(), pair.slice(i + 1).trim());
    }
  }

  async raw(method, path, body) {
    const base = env.studio.url.replace(/\/$/, '');
    const headers = { Accept: 'application/json', Referer: `${base}/` };
    if (this.cookies.size) headers.Cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
    if (method !== 'GET' && this.cookies.get('csrftoken')) headers['X-CSRFToken'] = this.cookies.get('csrftoken');
    let payload = body;
    if (body && !(body instanceof FormData)) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
    const res = await fetch(base + path, {
      method, headers, body: payload, redirect: 'manual', signal: AbortSignal.timeout(env.studio.timeoutMs),
    });
    this.keep(res);
    const text = await res.text();
    let data; try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    return { status: res.status, ok: res.ok, data };
  }

  async signIn() {
    await this.raw('GET', '/api/api/users/auth/csrf/');
    const r = await this.raw('POST', '/api/api/users/auth/login/', { email: env.studio.bridgeUser, password: env.studio.bridgePass });
    if (!r.ok) throw new Error(`Studio sign-in failed (${r.status})`);
    if (r.data?.mfa_required) throw new Error('Studio asked the bridge account for MFA; use an account without MFA');
    this.signedIn = true;
  }

  /** One call, signing in first and once more if the session has expired. */
  async call(method, path, body) {
    if (!this.signedIn) await this.signIn();
    let r = await this.raw(method, path, body);
    if (r.status === 401 || r.status === 403) { await this.signIn(); r = await this.raw(method, path, body); }
    if (!r.ok) throw new Error(`Studio ${method} ${path} answered ${r.status}: ${String(JSON.stringify(r.data)).slice(0, 200)}`);
    return r.data;
  }

  /** Follows Studio's {results, next} paging. */
  async all(path) {
    let url = `${path}${path.includes('?') ? '&' : '?'}page_size=500`;
    const rows = [];
    while (url) {
      const d = await this.call('GET', url);
      if (Array.isArray(d)) return d;
      rows.push(...(d?.results ?? []));
      // Studio's "next" links drop one /api from the path: keep ours, take only the page query.
      url = d?.next ? path.split('?')[0] + new URL(d.next).search : null;
    }
    return rows;
  }

  /** Runs one of Studio's saved models: multipart, as Studio's own predictor takes it. */
  predict(modelFile, fields, csv) {
    const fd = new FormData();
    fd.append('model_filename', modelFile);
    for (const [k, v] of Object.entries(fields ?? {})) fd.append(k, String(v));
    if (csv) fd.append('file', new Blob([csv], { type: 'text/csv' }), 'erss.csv');
    return this.call('POST', '/api/v2/execution-flows/ml-predict/', fd);
  }
}

// ── What the pull reads ──────────────────────────────────────────────────────

const HOUR = 3_600_000;
const hourStart = (ms) => new Date(Math.floor(ms / HOUR) * HOUR);
const dubaiDate = (ms) => new Date(ms + 4 * HOUR).toISOString().slice(0, 10);
const file = (p) => (p ? String(p).split(/[\\/]/).pop() : null);
/** Studio names model files <task>_<algorithm>_YYYYMMDD_HHMMSS.pkl, in UTC. */
function trainedAt(modelFile) {
  const m = /_(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})\.pkl$/.exec(modelFile ?? '');
  return m ? new Date(Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6])).toISOString() : null;
}
const round = (v, d = 3) => (typeof v === 'number' ? Math.round(v * 10 ** d) / 10 ** d : v);

/** The ERSS ML executions in Studio → model cards, and the current model file per key. */
async function pullModels(s) {
  const wanted = new Set(Object.values(studioScope.ml).map((m) => m.execution));
  const executions = (await s.all('/api/v2/execution-flows/')).filter((e) => wanted.has(e.name));
  const files = {};
  const results = [];
  for (const ex of executions) {
    for (const [key, r] of Object.entries(ex.training_results ?? {})) {
      const modelFile = file(r.model_path);
      if (!modelFile) continue;
      (files[ex.name] ??= {})[key] = modelFile;
      const md = r.metadata ?? {};
      results.push({
        type: 'model', key: `${ex.name}/${key}`,
        computed_at: trainedAt(modelFile) ?? new Date(ex.updated_at ?? nowMs()).toISOString(),
        source: { kind: 'model', name: ex.name, execution: ex.id, model: modelFile },
        payload: {
          execution: ex.name, model: key, modelFile,
          task: md.task_type ?? key.split('_')[0], algorithm: md.model_type ?? key.split('_').slice(1).join(' '),
          target: md.target_column ?? null,
          metrics: Object.fromEntries(Object.entries(r.metrics ?? {}).map(([k, v]) => [k, round(v)])),
          features: md.feature_columns?.length ?? null,
          // The columns a prediction must send, in order (services/studioPredict.js).
          featureColumns: Array.isArray(md.feature_columns) ? md.feature_columns
            : typeof md.feature_columns === 'string' ? md.feature_columns.split(',').map((c) => c.trim()) : null,
          trainSamples: md.train_samples ?? null, testSamples: md.test_samples ?? null,
          rows: ex.analysis_results?.row_count ?? null,
        },
      });
    }
  }
  return { files, results };
}

/** The ERSS KPIs in Studio's KPI Manager, with their latest value and state. */
async function pullKpis(s) {
  const kpis = (await s.all('/api/api/kpis/')).filter((k) => k.full_name?.startsWith(studioScope.kpiFolder));
  return kpis.map((k) => ({
    type: 'kpi.value', key: `kpi:${k.name}`,
    computed_at: new Date(k.latest_computed_at ?? k.updated_at ?? nowMs()).toISOString(),
    source: { kind: 'kpi', name: k.name, kpi: k.id },
    payload: {
      name: k.name, description: k.description ?? null, value: k.latest_value ?? null,
      unit: k.formula_definition?.output?.unit ?? null,
      state: k.is_active ? 'running' : 'stopped', health: k.health ?? null, healthReason: k.health_reason ?? null,
      cadenceSec: k.cadence_seconds ?? null, scope: k.asset_scope ?? null,
      lastRunAt: k.last_run_at ?? null, lastRunStatus: k.last_run_status ?? null,
    },
  }));
}

const zoneRefs = () => studioScope.zones.map((z) => z.ref);

/** Calls per Dubai day across the ERSS zones — the series the forecast model was trained on. */
async function dailyActuals(untilMs, days) {
  return many(
    `WITH days AS (
       SELECT generate_series(($1::timestamptz AT TIME ZONE 'Asia/Dubai')::date,
                              ($2::timestamptz AT TIME ZONE 'Asia/Dubai')::date - 1, interval '1 day')::date AS d),
     r AS (
       SELECT (v.reported_at AT TIME ZONE 'Asia/Dubai')::date AS d, COUNT(*)::int AS calls
         FROM v_incident_response v JOIN unnest($3::text[]) z(ref) ON v.zone_ref = z.ref OR v.zone_ref LIKE z.ref || '-%'
        WHERE v.reported_at >= $1 AND v.reported_at < $2 GROUP BY 1)
     SELECT to_char(days.d, 'YYYY-MM-DD') AS date, COALESCE(r.calls, 0) AS calls
       FROM days LEFT JOIN r ON r.d = days.d ORDER BY days.d`,
    [new Date(untilMs - days * 86_400_000).toISOString(), new Date(untilMs).toISOString(), zoneRefs()],
  );
}

/** Studio's forecast model asked for the coming days. Hourly is enough: the model is daily. */
async function pullForecast(s, files, now) {
  const cfg = studioScope.ml.forecast;
  const modelFile = files[cfg.execution]?.[cfg.model];
  if (!modelFile) throw new Error(`no ${cfg.model} model in "${cfg.execution}"`);
  const at = hourStart(now);
  // Studio's predictor counts periods from the end of the model's training split, so ask
  // far enough ahead to reach past today and keep only the days from today on.
  const r = await s.predict(modelFile, { periods: 180 });
  const today = dubaiDate(now);
  const days = (r.predictions ?? []).map((v, i) => ({ date: String(r.dates?.[i] ?? '').slice(0, 10), calls: Math.max(0, Math.round(v)) }))
    .filter((d) => d.date >= today).slice(0, cfg.horizonDays);
  if (!days.length) throw new Error('the forecast model no longer reaches today: retrain it in Studio');
  const actual = await dailyActuals(Date.parse(`${today}T00:00:00+04:00`), 28);
  return {
    type: 'forecast', key: 'zones:daily-calls',
    computed_at: at.toISOString(), valid_until: new Date(at.getTime() + 2 * HOUR).toISOString(),
    source: { kind: 'model', name: cfg.execution, model: modelFile },
    payload: {
      unit: 'calls/day', horizonDays: cfg.horizonDays, days, actual,
      next7: days.slice(0, 7).reduce((a, d) => a + d.calls, 0), total: days.reduce((a, d) => a + d.calls, 0),
    },
  };
}

/** Hourly calls across the ERSS zones, Dubai time, with the features the surge model takes. */
async function hourlyCalls(sinceMs, untilMs) {
  return many(
    `WITH hours AS (SELECT generate_series($1::timestamptz, $2::timestamptz - interval '1 hour', interval '1 hour') AS ts),
     r AS (
       SELECT date_trunc('hour', v.reported_at, 'Asia/Dubai') AS ts, COUNT(*)::int AS calls,
              COUNT(*) FILTER (WHERE v.priority = 'P1')::int AS p1
         FROM v_incident_response v JOIN unnest($3::text[]) z(ref) ON v.zone_ref = z.ref OR v.zone_ref LIKE z.ref || '-%'
        WHERE v.reported_at >= $1 AND v.reported_at < $2 GROUP BY 1)
     SELECT h.ts,
            to_char(h.ts AT TIME ZONE 'Asia/Dubai', 'YYYY-MM-DD HH24:MI:SS') AS local_ts,
            EXTRACT(hour FROM h.ts AT TIME ZONE 'Asia/Dubai')::int AS hour,
            EXTRACT(isodow FROM h.ts AT TIME ZONE 'Asia/Dubai')::int AS weekday,
            (EXTRACT(isodow FROM h.ts AT TIME ZONE 'Asia/Dubai') IN (6, 7))::int AS weekend,
            COALESCE(r.calls, 0) AS calls, COALESCE(r.p1, 0) AS p1_calls
       FROM hours h LEFT JOIN r ON r.ts = h.ts ORDER BY h.ts`,
    [new Date(sinceMs).toISOString(), new Date(untilMs).toISOString(), zoneRefs()],
  );
}

/** Studio's surge model scores the last week, hour by hour. */
async function pullSurge(s, files, now) {
  const cfg = studioScope.ml.surge;
  const modelFile = files[cfg.execution]?.[cfg.model];
  if (!modelFile) throw new Error(`no ${cfg.model} model in "${cfg.execution}"`);
  const until = hourStart(now).getTime();
  // Four weeks before the scored week give each hour of the day its usual level, to say
  // whether an hour Studio flags was busier or quieter than usual.
  const rows = await hourlyCalls(until - (cfg.hours + 28 * 24) * HOUR, until);
  const week = rows.slice(-cfg.hours);
  const usual = Array.from({ length: 24 }, () => [0, 0]);
  for (const r of rows.slice(0, -cfg.hours)) { usual[r.hour][0] += r.calls; usual[r.hour][1] += 1; }
  const cols = ['ts', 'hour', 'weekday', 'weekend', 'calls', 'p1_calls'];
  const csv = [cols.join(','), ...week.map((r) => [r.local_ts, r.hour, r.weekday, r.weekend, r.calls, r.p1_calls].join(','))].join('\n') + '\n';
  const p = await s.predict(modelFile, {}, csv);
  const hours = week.map((r, i) => {
    const typical = usual[r.hour][1] ? Math.round((usual[r.hour][0] / usual[r.hour][1]) * 10) / 10 : null;
    const unusual = p.predictions?.[i] === -1;
    return {
      ts: new Date(r.ts).toISOString(), local: r.local_ts.slice(0, 16), calls: r.calls, p1Calls: r.p1_calls, typical, unusual,
      kind: !unusual ? null : typical == null || r.calls >= typical ? 'surge' : 'lull',
      score: round(p.scores?.[i] ?? null),
    };
  });
  const at = new Date(until);
  return {
    type: 'anomaly', key: 'zones:hourly-calls',
    computed_at: at.toISOString(), valid_until: new Date(until + 2 * HOUR).toISOString(),
    source: { kind: 'model', name: cfg.execution, model: modelFile },
    payload: {
      hours, unusual: hours.filter((h) => h.unusual).length,
      surges: hours.filter((h) => h.kind === 'surge').length, lulls: hours.filter((h) => h.kind === 'lull').length,
      latest: hours.at(-1) ?? null,
    },
  };
}

// ── ERSS's rules in Studio's rules engine (Measurement Monitor) ─────────────

const MM = '/api/measurement-monitor';
const RULES_PREFIX = 'ERSS · ';
const refOf = (name) => /\(([^()]+)\)\s*$/.exec(name ?? '')?.[1] ?? null;

/**
 * The ERSS use cases' open findings (ops/studio/build-erss-rules.mjs), as one result:
 * type 'advisory', key 'erss:rules', computed when Studio last evaluated them. Each finding
 * pairs Studio's event (open since, last seen, occurrences, peak) with the rule's latest
 * insight for that asset (the text, the evidence, the advisory's title and recommendation).
 * services/advisories.js files them; the result's age is how ERSS knows Studio is still
 * evaluating, and so whether to run those detectors itself.
 */
async function pullRules(s) {
  const usecases = (await s.all(`${MM}/usecases/`)).filter((u) => u.usecase_name?.startsWith(RULES_PREFIX));
  if (!usecases.length) return null;
  const findings = [];
  const evaluated = [];
  for (const u of usecases) {
    if (u.last_evaluated_at) evaluated.push(Date.parse(u.last_evaluated_at));
    const [events, insights] = await Promise.all([
      s.all(`${MM}/events/?usecase=${u.usecase_id}`),
      s.call('GET', `${MM}/usecases/${u.usecase_id}/insights/?page_size=200`),
    ]);
    const latest = new Map();
    for (const i of insights?.results ?? insights ?? []) {
      const k = `${i.insight_id}\u0000${i.entity_name}`;
      if (!latest.has(k)) latest.set(k, i); // newest first
    }
    for (const e of events.filter((x) => x.status === 'open' && x.usecase === u.usecase_id)) {
      const i = latest.get(`${e.rule_id}\u0000${e.asset?.name}`);
      findings.push({
        ruleId: e.rule_id, ruleName: e.parameter_name, usecase: u.usecase_name,
        asset: { id: e.asset?.id ?? null, name: e.asset?.name ?? null, ref: refOf(e.asset?.name) },
        severity: e.severity, firstSeenAt: e.first_seen_at, lastSeenAt: e.last_seen_at,
        occurrences: e.occurrence_count, peak: e.peak_value, last: e.last_value, breachPct: e.last_breach_pct,
        insightAt: i?.timestamp ?? null, insightText: i?.insight_text ?? null,
        evidence: i?.metadata?.evidence_metrics ?? null,
        advisory: i?.advisory ? { title: i.advisory.name, recommendation: i.advisory.recommendation, status: i.advisory.status } : null,
      });
    }
  }
  const at = evaluated.length ? Math.max(...evaluated) : nowMs();
  return {
    type: 'advisory', key: 'erss:rules',
    computed_at: new Date(at).toISOString(),
    valid_until: new Date(at + 2 * HOUR).toISOString(),
    source: { kind: 'rules', name: 'ERSS · Studio rules', usecases: usecases.map((u) => u.usecase_name) },
    payload: {
      usecases: usecases.map((u) => ({ id: u.usecase_id, name: u.usecase_name, active: u.is_active, lastEvaluatedAt: u.last_evaluated_at })),
      findings,
    },
  };
}

// ── Starting a flow on request ───────────────────────────────────────────────

const flowIds = { at: 0, byName: new Map(), loading: null };
/** Studio's flow ids by full name; listed again at most every ten minutes. */
function loadFlowIds(fullName) {
  if (!pullConfigured() || flowIds.byName.has(fullName) || nowMs() - flowIds.at < 10 * 60_000) return Promise.resolve();
  client ??= new StudioClient();
  flowIds.loading ??= client.all('/api/api/flows/')
    .then((flows) => { flowIds.byName = new Map(flows.map((f) => [f.full_name, f.id])); })
    .finally(() => { flowIds.at = nowMs(); flowIds.loading = null; });
  return flowIds.loading;
}

/**
 * The flow's page in Studio (its design and its runs), for the console's "Open in Studio"
 * link; null until the flow's id is known (it is looked up in the background).
 */
export function flowLink(fullName) {
  const id = flowIds.byName.get(fullName);
  if (!id) { loadFlowIds(fullName).catch(() => {}); return null; }
  return env.studio.url ? `${env.studio.url.replace(/\/+$/, '')}/flows/library/${id}` : null;
}

/**
 * Starts one of the ERSS flows in Studio now (its Airflow schedule's "trigger"), by full name,
 * e.g. flows/erss/erss_overview. Used when the console asks for a figure Studio has not
 * computed yet. Returns false when the bridge is not configured or Studio refuses.
 */
export async function triggerFlow(fullName) {
  if (!pullConfigured()) return false;
  client ??= new StudioClient();
  await loadFlowIds(fullName);
  const id = flowIds.byName.get(fullName);
  if (!id) return false;
  await client.call('POST', `/api/api/flows/${id}/airflow/dag/current/trigger/`, {});
  return true;
}

let nudgeTimer = null;
/** Studio's "Send to ERSS" action: read the rules' findings now, once per burst of calls. */
/**
 * Runs one of Studio's saved models on a CSV (header + rows) and returns Studio's answer:
 * { predictions, probabilities, … }. Used for the per-incident predictions.
 */
export async function predictCsv(modelFile, csv) {
  if (!pullConfigured()) throw new Error('The Studio bridge is not configured');
  client ??= new StudioClient();
  return client.predict(modelFile, {}, csv);
}

export function nudgeRules() {
  if (!pullConfigured()) return false;
  if (nudgeTimer) return true;
  nudgeTimer = setTimeout(() => {
    nudgeTimer = null;
    client ??= new StudioClient();
    void step('rules', () => pullRules(client));
  }, 5_000);
  nudgeTimer.unref?.();
  return true;
}

// ── The pull loop ────────────────────────────────────────────────────────────

const state = {
  pullConfigured: false, pushConfigured: false,
  running: false, lastPullAt: null, lastOkAt: null, lastError: null,
  steps: {},
};

export const pullConfigured = () => Boolean(env.studio.url && env.studio.bridgeUser && env.studio.bridgePass);

export function status() {
  return {
    ...state, running: undefined,
    pullConfigured: pullConfigured(), pushConfigured: Boolean(env.studio.pushKey),
    studioUrl: env.studio.url || null, pullSec: env.studio.pullSec,
  };
}

let client = null;

async function step(name, fn) {
  const t0 = Date.now();
  try {
    const out = await fn();
    const list = Array.isArray(out) ? out : out ? [out] : [];
    let stored = 0;
    for (const e of list) {
      const bad = validateEnvelope(e);
      if (bad) throw new Error(`${name}: ${bad}`);
      if ((await accept(e, 'pull')).stored) stored += 1;
    }
    state.steps[name] = { ok: true, at: new Date().toISOString(), results: list.length, stored, ms: Date.now() - t0 };
    return out;
  } catch (err) {
    state.steps[name] = { ok: false, at: new Date().toISOString(), error: err.message, ms: Date.now() - t0 };
    logger.warn({ err: err.message }, `[studio-bridge] ${name} failed`);
    return null;
  }
}

/** One pull: models first (the forecast and surge steps need the current model files). */
export async function pullNow() {
  if (!pullConfigured()) throw new Error('The Studio bridge is not configured (STUDIO_URL, STUDIO_BRIDGE_USER, STUDIO_BRIDGE_PASS)');
  if (state.running) return status();
  state.running = true;
  state.lastPullAt = new Date().toISOString();
  try {
    client ??= new StudioClient();
    await ensureTable();
    const now = nowMs();
    let files = {};
    await step('models', async () => {
      const m = await pullModels(client);
      files = m.files;
      return m.results;
    });
    await step('kpis', () => pullKpis(client));
    await step('forecast', () => pullForecast(client, files, now));
    await step('surge', () => pullSurge(client, files, now));
    await step('rules', () => pullRules(client));
    const failed = Object.entries(state.steps).filter(([, v]) => !v.ok).map(([k]) => k);
    state.lastError = failed.length ? `failed: ${failed.join(', ')}` : null;
    if (!failed.length) state.lastOkAt = state.lastPullAt;
    await pool.query(`DELETE FROM studio_results WHERE type <> 'model' AND computed_at < now() - interval '90 days'`).catch(() => {});
    // The live KPIs arrive every minute: two days of them is plenty of history.
    await pool.query(`DELETE FROM studio_results WHERE key LIKE 'live:%' AND computed_at < now() - interval '2 days'`).catch(() => {});
  } catch (err) {
    state.lastError = err.message;
    logger.warn({ err: err.message }, '[studio-bridge] pull failed');
  } finally {
    state.running = false;
  }
  return status();
}

/** Boot: the table always; the pull loop only when the bridge account is configured. */
export function startStudioBridge() {
  ensureTable().catch((err) => logger.warn({ err: err.message }, '[studio-bridge] studio_results unavailable'));
  if (!pullConfigured()) {
    logger.info('[studio-bridge] pull off (STUDIO_URL / STUDIO_BRIDGE_USER / STUDIO_BRIDGE_PASS unset)');
    return;
  }
  const run = () => { void pullNow(); };
  setTimeout(run, 15_000).unref?.();
  setInterval(run, Math.max(env.studio.pullSec, 60) * 1000).unref?.();
  logger.info({ studio: env.studio.url, everySec: env.studio.pullSec }, '[studio-bridge] pulling from Studio');
}
