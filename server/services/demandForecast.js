/**
 * The demand forecast, kept current — the rows behind Analytics → Demand, the coverage
 * engine's demand weights and the Executive "held to account" tile.
 *
 * The seed used to write this table once: two weeks ahead, from the day it ran. Two weeks
 * later the forecast simply ended, and every panel that reads it went blank. It also scaled
 * a per-week rate down by 7 for an hour-of-week bucket that occurs once a week, so it
 * predicted a third of the calls that arrived, and its actuals were matched in the host's
 * time zone, so not one bucket was ever held to account.
 *
 * This is engines/demand.js's model, run over the database: for every community and every
 * hour, the exponentially weighted mean of the SAME hour on the SAME weekday in the weeks
 * before it (12-week half-life), with the Poisson 80% interval around it. Past hours are
 * forecast only from weeks that came before them, so the accuracy panel is a true backtest
 * rather than the model marking its own homework.
 *
 * Run by `npm run seed:derived` and by the server at start-up and every hour after.
 *
 * Astrikos Studio runs this same model ("ERSS · Demand forecast", ops/studio/flows/
 * erss_demand_forecast.py) on the counts `demandHistory()` serves it, and sends back one
 * result per community; `acceptStudioForecast()` writes them into this table, marked
 * computed_by = 'studio'. While Studio's forecast is fresh the hourly run here is skipped;
 * when it is not, this run takes over within ten minutes (services/analyticsSource.js).
 */

import { pool } from '../lib/db.js';
import { logger } from '../lib/logger.js';
import { ewmaBaseRate, poissonQuantile, METHOD } from '../engines/demand.js';
import { gate } from './analyticsSource.js';
import { registerSink } from './studioBridge.js';

const HOUR_MS = 3600_000;
const WEEK_MS = 7 * 24 * HOUR_MS;

/** Weeks of the same hour-of-week fed to the average — about two half-lives. */
export const LOOKBACK_WEEKS = 26;
/** Past hours kept forecast and scored — the accuracy panel's 30-day window. */
export const BACKTEST_DAYS = 30;
/** How far ahead the forecast runs — the Demand tab asks for at most 14 days. */
export const AHEAD_DAYS = 14;
/** A community with fewer calls than this in the lookback is too sparse to forecast. */
export const MIN_CALLS = 4;

let column = null;
/** Who computed each row: 'erss' (this file) or 'studio'. Added on first use. */
const ensureColumn = () => (column ??= pool.query(
  `ALTER TABLE demand_forecast ADD COLUMN IF NOT EXISTS computed_by text NOT NULL DEFAULT 'erss'`,
).catch((err) => { column = null; throw err; }));

/**
 * Recompute the forecast from BACKTEST_DAYS ago to AHEAD_DAYS ahead, and record what
 * actually arrived in every hour the history covers.
 *
 * @returns {{ rows: number, zones: number, scored: number }}
 */
export async function rollDemandForecast({ log = () => {} } = {}) {
  await ensureColumn();
  const hourNow = Math.floor(Date.now() / HOUR_MS) * HOUR_MS;
  const from = hourNow - BACKTEST_DAYS * 24 * HOUR_MS;
  const to = hourNow + AHEAD_DAYS * 24 * HOUR_MS;

  // Actuals only as far as the recorded history reaches. The history is carried forward at
  // start-up (db/seed/history.js), not continuously, so an hour after that point is not an
  // hour with no calls — it is an hour not yet written, and scoring it as zero would make
  // the model look biased high.
  const mark = await pool.query(`SELECT max(reported_at) AS mx FROM incidents WHERE is_seed`);
  const watermark = mark.rows[0]?.mx ? Math.floor(new Date(mark.rows[0].mx).getTime() / HOUR_MS) * HOUR_MS : from;
  const observedTo = Math.min(hourNow, watermark);   // first hour NOT fully observed

  const { rows: counts } = await pool.query(
    `SELECT i.zone_id AS "zoneId", floor(extract(epoch FROM i.reported_at) / 3600)::bigint AS h, COUNT(*)::int AS n
       FROM incidents i
       JOIN zones z ON z.id = i.zone_id
      WHERE i.is_seed AND z.level = 'community'
        AND i.reported_at >= $1 AND i.reported_at < $2
      GROUP BY 1, 2`,
    [new Date(from - LOOKBACK_WEEKS * WEEK_MS), new Date(observedTo)],
  );

  const byZone = new Map();
  for (const r of counts) {
    let m = byZone.get(r.zoneId);
    if (!m) byZone.set(r.zoneId, (m = new Map()));
    m.set(Number(r.h), r.n);
  }

  const zoneIds = [], buckets = [], predicted = [], lower = [], upper = [], actual = [];
  let zones = 0, scored = 0;
  for (const [zoneId, hours] of byZone) {
    let total = 0;
    for (const n of hours.values()) total += n;
    if (total < MIN_CALLS) continue;
    zones++;

    for (let b = from; b < to; b += HOUR_MS) {
      // The same hour on the same weekday, in each earlier week that has been observed —
      // an hour with no row had no calls, and that zero is data.
      const weekly = [];
      for (let k = 1; k <= LOOKBACK_WEEKS; k++) {
        const t = b - k * WEEK_MS;
        if (t >= observedTo) continue;
        weekly.push({ weeksAgo: weekly.length, count: hours.get(t / HOUR_MS) ?? 0 });
      }
      const lambda = ewmaBaseRate(weekly);
      if (lambda == null) continue;

      zoneIds.push(zoneId);
      buckets.push(new Date(b).toISOString());
      predicted.push(+lambda.toFixed(3));
      lower.push(poissonQuantile(lambda, 0.1));
      upper.push(poissonQuantile(lambda, 0.9));
      if (b + HOUR_MS <= observedTo) { actual.push(hours.get(b / HOUR_MS) ?? 0); scored++; }
      else actual.push(null);
    }
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // Earlier versions wrote under another model name; two models for one hour would be
    // summed together by every reader of this table.
    await client.query('DELETE FROM demand_forecast WHERE model <> $1', [METHOD]);
    await client.query(
      `INSERT INTO demand_forecast (zone_id, bucket_start, bucket_hours, predicted, lower_80, upper_80, actual, model, computed_at, computed_by)
       SELECT z, b, 1, p, lo, hi, a, $7, now(), 'erss'
         FROM unnest($1::uuid[], $2::timestamptz[], $3::float8[], $4::float8[], $5::float8[], $6::int[]) AS t(z, b, p, lo, hi, a)
       ON CONFLICT (zone_id, bucket_start, model) DO UPDATE SET
         predicted = EXCLUDED.predicted, lower_80 = EXCLUDED.lower_80, upper_80 = EXCLUDED.upper_80,
         actual = EXCLUDED.actual, computed_at = EXCLUDED.computed_at, computed_by = 'erss'`,
      [zoneIds, buckets, predicted, lower, upper, actual, METHOD],
    );
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }

  log(`  forecasts     ${zoneIds.length.toLocaleString()} rows over ${zones} communities, ${scored.toLocaleString()} hours held to account`);
  return { rows: zoneIds.length, zones, scored };
}

// ── Astrikos Studio's side ───────────────────────────────────────────────────

/**
 * What Studio's forecast flow needs to run this file's model: per community, the seeded
 * calls per hour over the lookback, and the hours that bound the run. Studio fetches it
 * from GET /api/studio/demand-history (routes/studio.js).
 */
export async function demandHistory() {
  const hourNow = Math.floor(Date.now() / HOUR_MS) * HOUR_MS;
  const from = hourNow - BACKTEST_DAYS * 24 * HOUR_MS;
  const mark = await pool.query(`SELECT max(reported_at) AS mx FROM incidents WHERE is_seed`);
  const watermark = mark.rows[0]?.mx ? Math.floor(new Date(mark.rows[0].mx).getTime() / HOUR_MS) * HOUR_MS : from;
  const observedTo = Math.min(hourNow, watermark);
  const { rows } = await pool.query(
    `SELECT z.ref, floor(extract(epoch FROM i.reported_at) / 3600)::bigint AS h, COUNT(*)::int AS n
       FROM incidents i JOIN zones z ON z.id = i.zone_id
      WHERE i.is_seed AND z.level = 'community' AND i.reported_at >= $1 AND i.reported_at < $2
      GROUP BY 1, 2 ORDER BY 1, 2`,
    [new Date(from - LOOKBACK_WEEKS * 7 * 24 * HOUR_MS), new Date(observedTo)],
  );
  const refs = [...new Set(rows.map((r) => r.ref))];
  const index = new Map(refs.map((r, i) => [r, i]));
  return {
    model: METHOD, lookbackWeeks: LOOKBACK_WEEKS, backtestDays: BACKTEST_DAYS, aheadDays: AHEAD_DAYS,
    minCalls: MIN_CALLS, halfLifeWeeks: 12, intervalP: 0.8,
    hourNow: hourNow / HOUR_MS, observedTo: observedTo / HOUR_MS,
    communities: refs,
    counts: rows.map((r) => [index.get(r.ref), Number(r.h), r.n]),
  };
}

/**
 * One community's forecast from Studio → demand_forecast rows, computed_by = 'studio'.
 * payload: { zone, start (ISO, first bucket), predicted[], lower80[], upper80[], actual[] }
 */
async function acceptStudioForecast(e) {
  await ensureColumn();
  const p = e.payload;
  const n = p.predicted?.length ?? 0;
  if (!p.zone || !n || p.lower80?.length !== n || p.upper80?.length !== n) throw new Error(`${e.key}: predicted/lower80/upper80 must be arrays of one length`);
  const z = await pool.query(`SELECT id FROM zones WHERE ref = $1 AND level = 'community'`, [p.zone]);
  if (!z.rows[0]) return { store: false };
  const start = Date.parse(p.start);
  const buckets = Array.from({ length: n }, (_, i) => new Date(start + i * HOUR_MS).toISOString());
  await pool.query(
    `INSERT INTO demand_forecast (zone_id, bucket_start, bucket_hours, predicted, lower_80, upper_80, actual, model, computed_at, computed_by)
     SELECT $1, b, 1, pr, lo, hi, a, $7, $8, 'studio'
       FROM unnest($2::timestamptz[], $3::float8[], $4::float8[], $5::float8[], $6::int[]) AS t(b, pr, lo, hi, a)
      WHERE pr IS NOT NULL
     ON CONFLICT (zone_id, bucket_start, model) DO UPDATE SET
       predicted = EXCLUDED.predicted, lower_80 = EXCLUDED.lower_80, upper_80 = EXCLUDED.upper_80,
       actual = EXCLUDED.actual, computed_at = EXCLUDED.computed_at, computed_by = 'studio'`,
    [z.rows[0].id, buckets, p.predicted, p.lower80, p.upper80, p.actual ?? new Array(n).fill(null), p.model ?? METHOD, e.computed_at],
  );
  return { store: false };
}
registerSink((e) => e.type === 'forecast' && /^community:[^:]+:hourly-demand$/.test(e.key), acceptStudioForecast);

/** Which of the two computed the forecast now on screen, and when. */
export async function forecastProvenance() {
  await ensureColumn();
  const { rows } = await pool.query(
    `SELECT computed_by, max(computed_at) AS at FROM demand_forecast
      WHERE bucket_start BETWEEN now() AND now() + interval '24 hours'
      GROUP BY 1 ORDER BY 2 DESC LIMIT 1`,
  );
  const r = rows[0];
  if (!r) return { source: 'erss', reason: 'no-forecast' };
  return r.computed_by === 'studio'
    ? { source: 'studio', name: 'ERSS · Demand forecast', computedAt: new Date(r.at).toISOString() }
    : { source: 'erss', computedAt: new Date(r.at).toISOString() };
}

let timer = null;
let lastLocalRoll = 0;

/**
 * Keep the forecast current. Every ten minutes: while Studio's forecast is fresh, nothing to
 * do; otherwise ERSS rolls its own — at once if Studio's has just gone stale, then hourly.
 */
export function startDemandForecastLoop(after = Promise.resolve()) {
  const run = async () => {
    try {
      const g = await gate('demand.forecast');
      if (g.useStudio) return;
      if (Date.now() - lastLocalRoll < HOUR_MS - 60_000) return;
      lastLocalRoll = Date.now();
      const r = await rollDemandForecast();
      logger.info({ ...r, because: g.reason }, '[forecast] demand forecast rolled forward by ERSS');
    } catch (err) {
      logger.warn({ err: err.message }, '[forecast] demand forecast roll failed — the last one stands');
    }
  };
  void after.catch(() => {}).then(run);
  timer = setInterval(run, 10 * 60_000);
  timer.unref?.();
}
