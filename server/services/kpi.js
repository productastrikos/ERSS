/**
 * Today's operational KPIs — the Operations KPI strip. docs/06 §2.4.
 *
 * Every figure comes from v_incident_response, the same view every other screen reads,
 * so the strip can never disagree with Analytics about what "response time" means.
 *
 * The response figures are Astrikos Studio's when it has a fresh result for today (its
 * "ERSS · Live KPIs" flow computes them every minute from the same incidents, by the same
 * definitions — ops/studio/flows/erss_live_kpis.py), and ERSS's own otherwise
 * (services/analyticsSource.js). The fleet counts are a live readout of the units table,
 * not analysis, and always come from here.
 */

import { pool } from '../lib/db.js';
import { nowIso, nowMs } from '../lib/clock.js';
import { jurisdiction } from '../config/jurisdiction.js';
import { pocFleet } from '../config/poc.js';
import { kpisBetween } from '../repos/incidents.js';
import { gstMidnightIso } from './eta.js';
import * as fanout from '../realtime/fanout.js';
import { resolve } from './analyticsSource.js';

const round = (v) => (v === null || v === undefined ? null : Math.round(Number(v)));

/** ERSS's own calculation of today's response figures. */
async function responseKpisLocal(from, to, scope) {
  const k = await kpisBetween(pool, from, to, scope);
  return {
    calls: k.calls,
    responded: k.responded,
    responseP50Sec: round(k.response_p50),
    responseP90Sec: round(k.response_p90),
    withinTargetPct: k.within_target_pct === null ? null : Math.round(Number(k.within_target_pct) * 10) / 10,
    acknowledgeP50Sec: round(k.ack_p50),
    turnoutMeanSec: round(k.turnout_mean),
    vrtP50Sec: round(k.vrt_p50),
    vrtSamples: k.vrt_n,
  };
}

const sameInstant = (a, b) => a != null && b != null && Date.parse(a) === Date.parse(b);

/** Studio's payload → the strip's shape (it carries the same names; this only picks them). */
const fromStudio = (p) => ({
  calls: p.calls, responded: p.responded,
  responseP50Sec: round(p.responseP50Sec), responseP90Sec: round(p.responseP90Sec),
  withinTargetPct: p.withinTargetPct == null ? null : Math.round(Number(p.withinTargetPct) * 10) / 10,
  acknowledgeP50Sec: round(p.acknowledgeP50Sec), turnoutMeanSec: round(p.turnoutMeanSec),
  vrtP50Sec: round(p.vrtP50Sec), vrtSamples: p.vrtSamples ?? null,
});

/**
 * Today's response figures — Studio's or ERSS's (services/analyticsSource.js), with which.
 * @returns {Promise<{ value: object, provenance: object }>}
 */
export function responseKpisToday(actor) {
  const from = gstMidnightIso(nowMs());
  const scope = actor?.zoneScope;
  return resolve('kpi.today', {
    local: () => responseKpisLocal(from, nowIso(), scope),
    fromStudio,
    accept: (p) => sameInstant(p.window?.from, from),
    scoped: Boolean(scope?.length),
  });
}

/** Today's median response by hour (GST) — Studio's with its KPIs, ERSS's otherwise. */
export function responseTrendToday(actor) {
  const from = gstMidnightIso(nowMs());
  const scope = actor?.zoneScope;
  return resolve('kpi.today', {
    local: () => responseTrendLocal(from),
    fromStudio: (p) => (p.trend ?? []).map((r) => ({ hour: r.hour, p50Sec: round(r.p50Sec), n: r.n })),
    accept: (p) => sameInstant(p.window?.from, from) && Array.isArray(p.trend),
    scoped: Boolean(scope?.length),
  });
}

async function responseTrendLocal(from) {
  const { rows } = await pool.query(`
    SELECT EXTRACT(HOUR FROM r.reported_at AT TIME ZONE 'Asia/Dubai')::int AS hour,
           percentile_cont(0.5) WITHIN GROUP (ORDER BY r.response_sec) AS p50,
           COUNT(*)::int AS n
      FROM v_incident_response r
     WHERE r.reported_at >= $1 AND r.response_sec IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM incidents x WHERE x.id = r.id AND x.is_resting)
     GROUP BY 1 ORDER BY 1`, [from]);
  return rows.map((r) => ({ hour: r.hour, p50Sec: r.p50 == null ? null : Math.round(r.p50), n: r.n }));
}

export async function kpisToday(actor) {
  const from = gstMidnightIso(nowMs());
  const to = nowIso();
  const [{ value: k, provenance }, fleetRes] = await Promise.all([
    responseKpisToday(actor),
    pool.query(`
      SELECT COUNT(*) FILTER (WHERE u.status NOT IN ('off_duty'))::int                     AS on_duty,
             COUNT(*) FILTER (WHERE u.status IN ('available','standby'))::int               AS available,
             COUNT(*)::int                                                                  AS total
        FROM units u JOIN agencies a ON a.id = u.agency_id
       WHERE u.archived_at IS NULL AND a.code = 'DCAS'
         AND ($1::text[] IS NULL OR u.ref = ANY($1::text[]))`, [pocFleet()]),
  ]);
  const f = fleetRes.rows[0];
  return {
    window: { from, to },
    source: provenance.source === 'studio' ? 'astrikos-studio' : 'v_incident_response',
    provenance,
    ...k,
    unitsOnDuty: f.on_duty,
    unitsAvailable: f.available,
    unitsTotal: f.total,
    targetSec: jurisdiction.targets.targetResponseSec,
  };
}

/**
 * Tell consoles the KPIs moved — debounced, because a single dispatch touches the
 * incident, the assignment and the fleet, and one refetch is enough.
 */
let tickTimer = null;
export function scheduleKpiTick() {
  if (tickTimer) return;
  tickTimer = setTimeout(() => {
    tickTimer = null;
    fanout.kpiTick(nowIso());
  }, 3000);
  tickTimer.unref?.();
}
