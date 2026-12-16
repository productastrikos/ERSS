/**
 * The Events subsystem — planned mass gatherings and the AI's medical-cover plan for each.
 *
 * Reads the event's permit facts (data/reference/events.js), the call history around the
 * venue at the same hours of the day, the DCAS stations and the hospitals, and hands them
 * to the pure planner (engines/eventPlan.js). A plan is cached for five minutes — the
 * history behind it moves by the day, not the second.
 *
 * Approval is held in memory for the trial: who approved which event's plan, and when.
 */

import { pool } from '../lib/db.js';
import { nowIso } from '../lib/clock.js';
import { EVENTS, eventByRef } from '../data/reference/events.js';
import { HOSPITALS, CHILDREN_ONLY_HOSPITALS } from '../data/reference/facilities.js';
import { planEvent, metres } from '../engines/eventPlan.js';

const GST = 'Asia/Dubai';
const HISTORY_MONTHS = 24;
const HISTORY_RADIUS_M = 1800;
const CELL_DEG = 0.0015;            // ≈ 150 m
const TTL_MS = 5 * 60_000;

const cache = new Map();            // ref → { at, plan }
const approvals = new Map();        // ref → { by, at }

/** The GST hours of the day the event runs across — the history is read at those hours only. */
function gstHours(event) {
  const hours = new Set();
  for (let t = Date.parse(event.opensAt); t <= Date.parse(event.endsAt); t += 30 * 60_000) {
    hours.add(new Date(t + 4 * 3600_000).getUTCHours());
  }
  return [...hours];
}

async function history(event) {
  const hours = gstHours(event);
  const params = [event.focus.lng, event.focus.lat, HISTORY_RADIUS_M, hours, CELL_DEG];
  const where = `ST_DWithin(i.geom::geography, ST_SetSRID(ST_MakePoint($1,$2),4326)::geography, $3)
     AND i.reported_at >= now() - interval '${HISTORY_MONTHS} months'
     AND EXTRACT(HOUR FROM i.reported_at AT TIME ZONE '${GST}')::int = ANY($4::int[])`;
  const [cells, totals] = await Promise.all([
    pool.query(
      `SELECT round(ST_X(i.geom) / $5) * $5 AS lng, round(ST_Y(i.geom) / $5) * $5 AS lat,
              COUNT(*)::int AS calls, COUNT(*) FILTER (WHERE i.priority IN ('P1','P2'))::int AS urgent
         FROM incidents i WHERE ${where}
        GROUP BY 1, 2 ORDER BY calls DESC LIMIT 30`, params),
    pool.query(`SELECT COUNT(*)::int AS calls, MIN(i.reported_at) AS "from", MAX(i.reported_at) AS "to"
                  FROM incidents i WHERE ${where}`, params.slice(0, 4)),
  ]);
  const t = totals.rows[0];
  return {
    hotspots: cells.rows.map((r) => ({ lng: +r.lng, lat: +r.lat, calls: r.calls, urgent: r.urgent })),
    calls: t.calls,
    window: t.from ? { from: new Date(t.from).toISOString(), to: new Date(t.to).toISOString() } : null,
  };
}

async function stations() {
  const { rows } = await pool.query(
    `SELECT s.ref, s.name, ST_X(s.geom) AS lng, ST_Y(s.geom) AS lat
       FROM stations s JOIN agencies a ON a.id = s.agency_id
      WHERE a.code = 'DCAS' AND s.dispatchable`);
  return rows;
}

const hospitals = () => HOSPITALS.filter((h) => !CHILDREN_ONLY_HOSPITALS.has(h.ref));

function summary(event) {
  const now = Date.now();
  const startsIn = Date.parse(event.opensAt) - now;
  return {
    ref: event.ref, name: event.name, short: event.short, venue: event.venue, kind: event.kind,
    organiser: event.organiser, focus: event.focus,
    focusAt: event.focusAt, opensAt: event.opensAt, endsAt: event.endsAt,
    attendance: event.attendance,
    peakOnSite: Math.round(event.attendance * Math.max(...event.profile.map((p) => p[1]))),
    status: now > Date.parse(event.endsAt) ? 'past' : startsIn <= 0 ? 'live' : 'upcoming',
    daysAway: Math.max(0, Math.ceil(startsIn / 86_400_000)),
    approved: approvals.get(event.ref) ?? null,
  };
}

export function listEvents() {
  return EVENTS.map(summary).sort((a, b) => Date.parse(a.opensAt) - Date.parse(b.opensAt));
}

/** The event's live summary (status, days away, approval): ERSS's own state, never Studio's. */
export function summaryFor(ref) {
  const event = eventByRef(ref);
  return event ? summary(event) : null;
}

/** What Astrikos Studio's ERSS · Events flow needs that lives in code, not the database. */
export function eventInputs(ref) {
  const event = eventByRef(ref);
  return event ? { event, hospitals: hospitals() } : null;
}

export async function planFor(ref) {
  const plan = await planCore(ref);
  return plan && { ...plan, value: { ...plan.value, summary: summary(eventByRef(ref)) } };
}

/** The plan without the live summary: what the ERSS · Events flow computes in Studio. */
export async function planCore(ref) {
  const event = eventByRef(ref);
  if (!event) return null;
  const hit = cache.get(ref);
  let plan = hit && Date.now() - hit.at < TTL_MS ? hit.plan : null;
  if (!plan) {
    const [h, s] = await Promise.all([history(event), stations()]);
    plan = planEvent({ event, hotspots: h.hotspots, stations: s, hospitals: hospitals(), historyWindow: h.window, historyCalls: h.calls });
    plan.value.hotspots = h.hotspots;
    plan.value.stations = s.filter((x) => metres(x, event.focus) <= 2500);
    plan.value.hospitals = hospitals().map(({ ref: r, name, lng, lat, edBeds }) => ({ ref: r, name, lng, lat, edBeds, distanceM: Math.round(metres({ lng, lat }, event.focus)) }))
      .sort((a, b) => a.distanceM - b.distanceM).slice(0, 3);
    plan.value.geometry = {
      focus: event.focus, zones: event.zones, exits: event.exits, closures: event.closures,
      route: event.route ?? null, sites: event.sites,
    };
    cache.set(ref, { at: Date.now(), plan });
  }
  return plan;
}

export function approve(ref, actor) {
  const event = eventByRef(ref);
  if (!event) return null;
  approvals.set(ref, { by: actor?.name ?? actor?.ref ?? 'Duty officer', at: nowIso() });
  return summary(event);
}

