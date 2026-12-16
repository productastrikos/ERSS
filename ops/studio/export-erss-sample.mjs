#!/usr/bin/env node
/**
 * Exports ERSS sample data as CSV for Astrikos Studio's ML wizard (ops/studio/README.md).
 * Reads the ERSS database (server/.env); writes ops/studio/data/ (gitignored).
 *
 *   node --env-file=server/.env ops/studio/export-erss-sample.mjs [--until 2026-12-08] [--days 90]
 *
 *   zone-demand-hourly.csv   one row per hour × ERSS zone (server/config/studio.js): calls, P1 calls,
 *                            plus the calendar features a forecaster can use. Zero-filled.
 *   city-demand-hourly.csv   the same, summed over the zones: one series (surge detection).
 *   city-demand-daily.csv    the same per day (the forecast: Studio's predictor steps in days).
 *   incident-response.csv    one row per incident with a response time: what was known at dispatch
 *                            (priority, kind, zone class, hour, weekday, unit kind, the routed ETA)
 *                            → response_sec, within_target. For the regression / classification models.
 *                            Response times outside 30 s – 1 h are left out: they are incidents that
 *                            were never closed properly (one ran six days), not response times.
 *
 * Times are Dubai local (GST, UTC+4), written as `YYYY-MM-DD HH:00:00`, because demand follows
 * the local day.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { studioScope } from '../../server/config/studio.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(HERE, 'data');
const arg = (f, d) => { const i = process.argv.indexOf(f); return i > 0 ? process.argv[i + 1] : d; };
const until = new Date(`${arg('--until', '2026-12-08')}T00:00:00+04:00`);
const days = Number(arg('--days', 90));
const since = new Date(until.getTime() - days * 86_400_000);

const pool = new pg.Pool({
  host: process.env.DB_HOST || process.env.PGHOST, port: Number(process.env.DB_PORT || process.env.PGPORT || 5432),
  database: process.env.DB_NAME || process.env.PGDATABASE, user: process.env.DB_USER || process.env.PGUSER,
  password: process.env.DB_PASSWORD || process.env.PGPASSWORD, max: 2,
});

const csv = (rows, cols) => [cols.join(','), ...rows.map((r) => cols.map((c) => {
  const v = r[c]; if (v == null) return ''; const s = String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}).join(','))].join('\n') + '\n';
const write = (name, rows, cols) => { fs.writeFileSync(path.join(OUT, name), csv(rows, cols)); console.log(`  ${name}: ${rows.length} rows`); };

const refs = studioScope.zones.map((z) => z.ref);
const ZONE_SQL = `
WITH hours AS (SELECT generate_series($1::timestamptz, $2::timestamptz - interval '1 hour', interval '1 hour') AS ts),
z AS (SELECT unnest($3::text[]) AS ref),
r AS (
  SELECT date_trunc('hour', v.reported_at, 'Asia/Dubai') AS ts, z.ref, COUNT(*)::int AS calls, COUNT(*) FILTER (WHERE v.priority = 'P1')::int AS p1
    FROM v_incident_response v JOIN z ON v.zone_ref = z.ref OR v.zone_ref LIKE z.ref || '-%'
   WHERE v.reported_at >= $1 AND v.reported_at < $2 GROUP BY 1, 2
)
SELECT to_char(h.ts AT TIME ZONE 'Asia/Dubai', 'YYYY-MM-DD HH24:00:00') AS ts,
       EXTRACT(hour FROM h.ts AT TIME ZONE 'Asia/Dubai')::int AS hour,
       EXTRACT(isodow FROM h.ts AT TIME ZONE 'Asia/Dubai')::int AS weekday,
       (EXTRACT(isodow FROM h.ts AT TIME ZONE 'Asia/Dubai') IN (6, 7))::int AS weekend,
       z.ref AS zone_ref, COALESCE(r.calls, 0) AS calls, COALESCE(r.p1, 0) AS p1_calls
  FROM hours h CROSS JOIN z LEFT JOIN r ON r.ts = h.ts AND r.ref = z.ref
 ORDER BY h.ts, z.ref`;

const INCIDENT_SQL = `
SELECT v.ref, to_char(v.reported_at AT TIME ZONE 'Asia/Dubai', 'YYYY-MM-DD HH24:MI:SS') AS reported_at,
       v.priority, v.kind, v.zone_ref, v.zone_class, v.gst_hour AS hour, v.gst_dow AS weekday, v.unit_kind,
       round(v.call_handling_sec) AS call_handling_sec, round(v.turnout_sec) AS turnout_sec,
       round(v.route_proposed_sec) AS route_eta_sec, round(v.travel_sec) AS travel_sec, round(v.response_sec) AS response_sec, v.within_target::int AS within_target
  FROM v_incident_response v
 WHERE v.reported_at >= $1 AND v.reported_at < $2 AND v.response_sec BETWEEN 30 AND 3600 AND v.unit_kind IS NOT NULL AND v.route_proposed_sec IS NOT NULL
 ORDER BY v.reported_at`;

fs.mkdirSync(OUT, { recursive: true });
console.log(`ERSS sample ${since.toISOString()} → ${until.toISOString()} (${days} days), ${refs.length} zones`);
const zone = (await pool.query(ZONE_SQL, [since, until, refs])).rows;
write('zone-demand-hourly.csv', zone, ['ts', 'hour', 'weekday', 'weekend', 'zone_ref', 'calls', 'p1_calls']);

const city = new Map();
for (const r of zone) {
  const c = city.get(r.ts) || { ts: r.ts, hour: r.hour, weekday: r.weekday, weekend: r.weekend, calls: 0, p1_calls: 0 };
  c.calls += r.calls; c.p1_calls += r.p1_calls; city.set(r.ts, c);
}
write('city-demand-hourly.csv', [...city.values()], ['ts', 'hour', 'weekday', 'weekend', 'calls', 'p1_calls']);

const daily = new Map();
for (const r of city.values()) {
  const d = r.ts.slice(0, 10);
  const c = daily.get(d) || { date: d, weekday: r.weekday, weekend: r.weekend, calls: 0, p1_calls: 0 };
  c.calls += r.calls; c.p1_calls += r.p1_calls; daily.set(d, c);
}
write('city-demand-daily.csv', [...daily.values()], ['date', 'weekday', 'weekend', 'calls', 'p1_calls']);

const inc = (await pool.query(INCIDENT_SQL, [since, until])).rows;
// Studio's ML engine takes numbers only: priority as its level, and one 0/1 column per incident
// kind, zone class and unit kind (kind_rta, zone_urban, unit_ALS …). The text columns stay for
// people reading the file; train-erss-models.mjs picks the numeric ones as features.
const oneHot = { kind: 'kind', zone_class: 'zone', unit_kind: 'unit' };
const levels = Object.fromEntries(Object.keys(oneHot).map((c) => [c, [...new Set(inc.map((r) => r[c]))].sort()]));
const encoded = [];
for (const r of inc) {
  r.priority_level = Number(String(r.priority).replace(/\D/g, '')) || null;
  for (const [c, p] of Object.entries(oneHot)) for (const v of levels[c]) { const k = `${p}_${v}`; r[k] = r[c] === v ? 1 : 0; if (!encoded.includes(k)) encoded.push(k); }
}
write('incident-response.csv', inc, ['ref', 'reported_at', 'priority', 'kind', 'zone_ref', 'zone_class', 'unit_kind', 'priority_level', 'hour', 'weekday', 'route_eta_sec', ...encoded,
  'call_handling_sec', 'turnout_sec', 'travel_sec', 'response_sec', 'within_target']);
await pool.end();
