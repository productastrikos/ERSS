/**
 * Per-incident predictions from Astrikos Studio's ML models.
 *
 * Studio trained two XGBoost models on ERSS's history (ops/studio/train-erss-models.mjs,
 * execution "ERSS · Response time & target breach"): the call-to-scene response time
 * (regression) and whether the priority's target will be met (classification). Both take only
 * what is known once an ambulance is chosen: priority, kind, zone class, ambulance kind, the
 * hour and weekday (GST), and the route ETA quoted at dispatch.
 *
 * When an ambulance is offered, ERSS asks Studio's predictor (POST ml-predict, about 0.35 s)
 * and keeps the answer as a Studio result: type 'prediction', key `incident:<ref>`. The AI
 * advisory card reads it. ERSS has no ML model of its own: if Studio cannot answer, the card
 * says so and keeps its route-based forecast (engines/foresight.js).
 *
 * Held to account before it is shown: every 30 minutes the models are run on the last 200
 * completed responses. A model that does no better than the plain baseline (the average
 * response time; "always within target" for the target model) is held back: the card says the
 * model is held back and why, and the Data sources page shows the numbers.
 */

import { pool, one } from '../lib/db.js';
import { logger } from '../lib/logger.js';
import { bus } from '../lib/bus.js';
import { nowMs } from '../lib/clock.js';
import { studioScope } from '../config/studio.js';
import { jurisdiction } from '../config/jurisdiction.js';
import { accept, latest, latestOne, predictCsv, pullConfigured } from './studioBridge.js';

const TARGET = Object.fromEntries(jurisdiction.priorities.map((p) => [p.code, p.targetSec]));
const CFG = { responseTime: studioScope.ml.responseTime, targetBreach: studioScope.ml.targetBreach };
const WAIT_MS = 2_500;
const MODELS_TTL_MS = 60_000;

// ── The models Studio holds ──────────────────────────────────────────────────

let modelsCache = { at: 0, value: null };
/** The current model file and feature columns of each, from the bridge's last pull. */
export async function currentModels() {
  if (modelsCache.value && nowMs() - modelsCache.at < MODELS_TTL_MS) return modelsCache.value;
  const rows = await latest(['model']).catch(() => []);
  const pick = (cfg) => rows.find((r) => r.key === `${cfg.execution}/${cfg.model}`) ?? null;
  const value = { responseTime: pick(CFG.responseTime), targetBreach: pick(CFG.targetBreach) };
  modelsCache = { at: nowMs(), value };
  return value;
}

// ── One incident ─────────────────────────────────────────────────────────────

/** What the models take, for one incident: known once its ambulance is chosen. */
async function inputsOf(ref) {
  const r = await one(
    `SELECT v.ref, v.priority::text AS priority, v.kind, v.zone_class, v.unit_kind, v.gst_hour AS hour, v.gst_dow AS weekday,
            round(v.route_proposed_sec)::int AS route_eta_sec, v.response_sec, v.within_target
       FROM v_incident_response v WHERE v.ref = $1`, [ref]).catch(() => null);
  if (!r || r.unit_kind == null || r.route_eta_sec == null) return null;
  return r;
}

/** One CSV row in the model's own column order, encoded as export-erss-sample.mjs encodes it. */
function rowOf(cols, r) {
  return cols.map((c) => {
    if (c === 'priority_level') return Number(String(r.priority).replace(/\D/g, '')) || 0;
    if (c === 'hour') return r.hour;
    if (c === 'weekday') return r.weekday;
    if (c === 'route_eta_sec') return r.route_eta_sec;
    if (c.startsWith('kind_')) return r.kind === c.slice(5) ? 1 : 0;
    if (c.startsWith('zone_')) return r.zone_class === c.slice(5) ? 1 : 0;
    if (c.startsWith('unit_')) return r.unit_kind === c.slice(5) ? 1 : 0;
    return 0;
  });
}
const csvOf = (cols, rows) => [cols.join(','), ...rows.map((r) => rowOf(cols, r).join(','))].join('\n') + '\n';
const inputsKey = (r) => [r.priority, r.kind, r.zone_class, r.unit_kind, r.hour, r.weekday, r.route_eta_sec].join('|');

/** Asks Studio for both models' answers on some incidents' inputs. */
async function ask(models, rows) {
  const rt = models.responseTime?.payload, tb = models.targetBreach?.payload;
  if (!rt?.featureColumns || !tb?.featureColumns) throw new Error('Studio\'s response-time models are not pulled yet');
  const [a, b] = await Promise.all([
    predictCsv(rt.modelFile, csvOf(rt.featureColumns, rows)),
    predictCsv(tb.modelFile, csvOf(tb.featureColumns, rows)),
  ]);
  return rows.map((_, i) => ({
    responseSec: a.predictions?.[i] != null ? Math.max(0, Math.round(a.predictions[i])) : null,
    // Class 1 = within target (the training target is within_target 0/1).
    withinTargetPct: b.probabilities?.[i]?.[1] != null ? Math.round(b.probabilities[i][1] * 1000) / 10
      : b.predictions?.[i] != null ? b.predictions[i] * 100 : null,
  }));
}

const inflight = new Map();   // ref → Promise
/** Predicts one incident in Studio and keeps the answer as a Studio result. */
function predict(ref, r) {
  if (inflight.has(ref)) return inflight.get(ref);
  const p = (async () => {
    const models = await currentModels();
    const t0 = nowMs();
    const [out] = await ask(models, [r]);
    const rt = models.responseTime.payload;
    const e = {
      type: 'prediction', key: `incident:${ref}`,
      computed_at: new Date().toISOString(),
      source: { kind: 'model', name: rt.execution, models: [models.responseTime.payload.modelFile, models.targetBreach.payload.modelFile], ms: nowMs() - t0 },
      payload: {
        ref, ...out, targetSec: TARGET[r.priority] ?? null,
        inputs: { priority: r.priority, kind: r.kind, zoneClass: r.zone_class, unitKind: r.unit_kind, hour: r.hour, weekday: r.weekday, routeEtaSec: r.route_eta_sec },
        inputsKey: inputsKey(r), algorithm: rt.algorithm ?? 'XGBoost', execution: rt.execution,
      },
    };
    await accept(e, 'pull');
    return latestOne('prediction', e.key);
  })().finally(() => inflight.delete(ref));
  inflight.set(ref, p);
  return p;
}

const shaped = (row, r = null) => ({
  ...row.payload,
  actual: r?.response_sec != null ? { responseSec: r.response_sec, withinTarget: r.within_target ?? null } : null,
  provenance: { source: 'studio', name: row.payload.execution ?? row.source?.name, computedAt: row.computedAt, ms: row.source?.ms ?? null, model: row.payload.algorithm },
});

/**
 * Studio's prediction for one incident: the held one while its inputs are unchanged, else a
 * new one (waiting up to 2.5 s). Without an ambulance there is nothing to predict yet.
 */
export async function mlFor(ref, { waitMs = WAIT_MS } = {}) {
  const r = await inputsOf(ref);
  if (!r) return { provenance: { source: 'none', reason: 'not-dispatched' } };
  if (!pullConfigured()) return { provenance: { source: 'none', reason: 'bridge-off' } };
  const check = await Promise.race([backtest().catch(() => null), new Promise((res) => setTimeout(() => res(null), waitMs))]);
  const pass = { response: check?.responsePasses !== false, target: check?.targetPasses !== false };
  if (!pass.response && !pass.target) {
    return { provenance: { source: 'none', reason: 'model-failed-check' }, check: checkSummary(check) };
  }
  const gated = (out) => (!out ? out : {
    ...out,
    responseSec: pass.response ? out.responseSec : null,
    withinTargetPct: pass.target ? out.withinTargetPct : null,
    check: checkSummary(check),
  });
  const held = await latestOne('prediction', `incident:${ref}`).catch(() => null);
  if (held?.payload?.inputsKey === inputsKey(r)) return gated(shaped(held, r));
  try {
    const got = await Promise.race([predict(ref, r), new Promise((res) => setTimeout(() => res(null), waitMs))]);
    if (got) return gated(shaped(got, r));
    return { provenance: { source: 'none', reason: 'studio-slow' } };
  } catch (err) {
    logger.warn({ ref, err: err.message }, '[studio-predict] Studio could not predict');
    return { provenance: { source: 'none', reason: 'studio-error', error: err.message } };
  }
}

// ── Held to account ──────────────────────────────────────────────────────────

const checkSummary = (c) => (c ? {
  at: c.at, responses: c.responses,
  responseMaeSec: c.responseMaeSec, baselineMaeSec: c.baselineMaeSec, responsePasses: c.responsePasses,
  withinTargetRightPct: c.withinTargetRightPct, baseRatePct: c.baseRatePct, targetPasses: c.targetPasses,
} : null);

let backtestCache = { at: 0, value: null };
/**
 * The models on the last completed responses, against what happened: mean absolute error of
 * the response time, and how often the within-target call was right. Cached for 30 minutes.
 */
export async function backtest({ limit = 200 } = {}) {
  if (backtestCache.value && nowMs() - backtestCache.at < 30 * 60_000) return backtestCache.value;
  const models = await currentModels();
  const { rows } = await pool.query(
    `SELECT v.ref, v.priority::text AS priority, v.kind, v.zone_class, v.unit_kind, v.gst_hour AS hour, v.gst_dow AS weekday,
            round(v.route_proposed_sec)::int AS route_eta_sec, v.response_sec, v.within_target
       FROM v_incident_response v
      WHERE v.response_sec BETWEEN 30 AND 3600 AND v.unit_kind IS NOT NULL AND v.route_proposed_sec IS NOT NULL
        AND v.within_target IS NOT NULL
      ORDER BY v.reported_at DESC LIMIT $1`, [limit]);
  if (!rows.length) return null;
  const t0 = nowMs();
  const out = await ask(models, rows);
  let absErr = 0, n = 0, right = 0, m = 0;
  for (let i = 0; i < rows.length; i += 1) {
    if (out[i].responseSec != null) { absErr += Math.abs(out[i].responseSec - rows[i].response_sec); n += 1; }
    if (out[i].withinTargetPct != null) { m += 1; if ((out[i].withinTargetPct >= 50) === rows[i].within_target) right += 1; }
  }
  // The baselines a model must beat: the average response time of the same rows, and saying
  // whichever outcome is more common (usually "within target") every time.
  const meanSec = rows.reduce((a, r) => a + r.response_sec, 0) / rows.length;
  const baselineMae = rows.reduce((a, r) => a + Math.abs(r.response_sec - meanSec), 0) / rows.length;
  const withinShare = rows.filter((r) => r.within_target).length / rows.length;
  const baseRatePct = Math.round(Math.max(withinShare, 1 - withinShare) * 1000) / 10;
  const responseMaeSec = n ? Math.round(absErr / n) : null;
  const withinTargetRightPct = m ? Math.round((right / m) * 1000) / 10 : null;
  const value = {
    at: new Date().toISOString(), responses: rows.length, ms: nowMs() - t0,
    responseMaeSec, baselineMaeSec: Math.round(baselineMae),
    // Pass = clearly better than the baseline: at least a fifth less error, or a point more right.
    responsePasses: responseMaeSec != null && responseMaeSec <= 0.8 * baselineMae,
    withinTargetRightPct, baseRatePct,
    targetPasses: withinTargetRightPct != null && withinTargetRightPct >= baseRatePct + 1,
    models: {
      responseTime: models.responseTime ? { file: models.responseTime.payload.modelFile, trainedAt: models.responseTime.computedAt, metrics: models.responseTime.payload.metrics } : null,
      targetBreach: models.targetBreach ? { file: models.targetBreach.payload.modelFile, trainedAt: models.targetBreach.computedAt, metrics: models.targetBreach.payload.metrics } : null,
    },
  };
  backtestCache = { at: nowMs(), value };
  return value;
}

/** The last check, if one has run: the Data sources page shows it without asking Studio again. */
export const lastBacktest = () => backtestCache.value;

/** How many incidents Studio has predicted, and in how long. */
export async function predictionStats() {
  const { rows } = await pool.query(
    `SELECT COUNT(*)::int AS predictions, COUNT(*) FILTER (WHERE computed_at > now() - interval '24 hours')::int AS today,
            max(computed_at) AS last_at,
            percentile_cont(0.5) WITHIN GROUP (ORDER BY (source->>'ms')::int) AS ms_p50
       FROM studio_results WHERE type = 'prediction'`).catch(() => ({ rows: [{}] }));
  const r = rows[0] ?? {};
  return { predictions: r.predictions ?? 0, today: r.today ?? 0, lastAt: r.last_at ?? null, msP50: r.ms_p50 != null ? Math.round(r.ms_p50) : null };
}

/** Boot: each ambulance offered gets its prediction asked for at once, not when first read. */
export function startStudioPredict() {
  if (!pullConfigured()) return;
  bus.on('assignment:offer', ({ incident }) => {
    const ref = incident?.ref;
    if (!ref) return;
    // The offer's row lands a moment after the event: ask once it is there.
    setTimeout(() => { mlFor(ref, { waitMs: 10_000 }).catch(() => {}); }, 1_500).unref?.();
  });
}
