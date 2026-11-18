/**
 * Foresight — the alerts an incident is about to cause, said before they are raised.
 *
 * The alert centre (services/alerts.js) reports what has happened. This reads the same live
 * state a few minutes earlier — the chosen ambulance and its arrival, how many ambulances the
 * sector keeps once it leaves, the nearest ED's load, what the camera measured, what callers
 * have added — and hands it to engines/foresight.js, which says which alerts are coming, how
 * soon, on what basis and what would head them off.
 *
 * Two surfaces, one source:
 *   - the incident panel's "AI advisory" card reads `forecastFor`, re-read as the story moves
 *   - the alert centre gets ONE advisory per incident, and another only when the forecast
 *     itself changes (a caller reports a trapped driver and Civil Defence joins the list)
 *
 * Restraint is the rule, as in alerts.js: P1 and P2 only, and nothing is raised when the
 * forecast has not changed since it was last said.
 */

import { pool, one } from '../lib/db.js';
import { bus } from '../lib/bus.js';
import { nowIso, nowMs } from '../lib/clock.js';
import { logger } from '../lib/logger.js';
import { jurisdiction } from '../config/jurisdiction.js';
import { pocFleet } from '../config/poc.js';
import * as incidents from '../repos/incidents.js';
import * as detection from '../engines/detection.js';
import { foresee } from '../engines/foresight.js';
import { raise, list as listAlerts } from './alerts.js';
import * as decisions from './decisions.js';
import { callSummary } from './callTaker.js';
import * as dispatchSvc from './dispatch.js';

const TARGET = Object.fromEntries(jurisdiction.priorities.map((p) => [p.code, p.targetSec]));
const ARRIVED = new Set(['onscene', 'transporting', 'at_hospital', 'resolved_on_scene', 'cleared']);
const BEFORE_TRANSPORT = new Set(['offered', 'acknowledged', 'enroute']);

/** How many vehicles a minute the queue behind the obstruction is growing, from the camera's evidence rows. */
function queueGrowth(det) {
  const row = det?.evidence?.find((e) => /queue/i.test(e.label));
  const m = row ? /([+-]?\d+(?:\.\d+)?)\s*vehicles?\s*\/\s*min/i.exec(row.value) : null;
  return m ? Number(m[1]) : null;
}

/** The sector the chosen ambulance is in, and how many stay available once it is committed. */
async function sectorFor(unitRef) {
  const row = await one(`
    SELECT s.ref, s.name,
           COUNT(u2.id) FILTER (WHERE u2.status IN ('available', 'standby') AND u2.ref <> $1)::int AS available_after
      FROM units u
      JOIN zones s ON s.level = 'sector' AND ST_Contains(s.geom, u.current_geom)
      LEFT JOIN units u2 ON ST_Contains(s.geom, u2.current_geom) AND u2.archived_at IS NULL
                        AND u2.kind IN ('ALS', 'BLS', 'MICU') AND u2.agency_id = u.agency_id
                        AND ($2::text[] IS NULL OR u2.ref = ANY($2::text[]))
     WHERE u.ref = $1
     GROUP BY s.ref, s.name`, [unitRef, pocFleet()]).catch(() => null);
  if (!row) return null;
  const raised = listAlerts(150).some((a) => a.category === 'coverage' && a.zoneRef === row.ref);
  return { ref: row.ref, name: row.name, availableAfter: row.available_after, raised };
}

/** Where the hospital engine would send this patient now, re-asked at most every 30 s (it drives OSRM). */
const hospitalPick = new Map();
const HOSPITAL_TTL_MS = 30_000;

/** The hospital engine's current pick, with this incident's patients added to its load. */
async function hospitalFor(ref, actor, patients) {
  const cached = hospitalPick.get(ref);
  if (cached && Date.now() - cached.at < HOSPITAL_TTL_MS) return cached.value;
  const rec = await dispatchSvc.hospitalRecommendation(ref, actor).catch(() => null);
  const top = rec?.value?.hospitals?.[0];
  let value = null;
  if (top) {
    const h = await one('SELECT ed_beds, ed_occupied FROM hospitals WHERE ref = $1', [top.ref]).catch(() => null);
    if (h?.ed_beds) {
      const pct = (n) => Math.round((100 * n) / h.ed_beds);
      value = { name: top.name, nowPct: pct(h.ed_occupied), projectedPct: pct(h.ed_occupied + (top.inbound ?? 0) + patients), inbound: top.inbound ?? 0 };
    }
  }
  hospitalPick.set(ref, { at: Date.now(), value });
  return value;
}

/** The forecast for one incident, as the engine's EngineResult. */
export async function forecastFor(ref, actor = null) {
  const tr = await decisions.trace(ref, actor);   // scope check — throws not-found outside it
  const row = await incidents.incidentRow(pool, ref);
  const inc = tr.incident;
  const now = nowMs();
  const a = tr.assignment;
  const chosenRef = a?.unitRef ?? tr.chosenRef ?? null;
  const cand = tr.candidates.find((c) => c.unitRef === chosenRef) ?? null;

  const dispatch = { state: 'none', dueAtMs: null, unitRef: chosenRef, callsign: a?.callsign ?? cand?.callsign ?? null, arrivesAtMs: null };
  if (a) {
    dispatch.state = 'assigned';
    if (!ARRIVED.has(a.state)) {
      dispatch.arrivesAtMs = a.live?.etaSec != null ? now + a.live.etaSec * 1000 : (a.etaPredictedAt ? Date.parse(a.etaPredictedAt) : null);
    }
  } else if (tr.pending) {
    dispatch.state = 'pending';
    dispatch.dueAtMs = Date.parse(tr.pending.dueAt);
    if (cand?.arrivalSec != null) dispatch.arrivesAtMs = dispatch.dueAtMs + cand.arrivalSec * 1000;
  } else if (cand?.arrivalSec != null) {
    dispatch.arrivesAtMs = now + cand.arrivalSec * 1000;
  }

  const open = !inc.closedAt;
  const beforeScene = open && (!a || !ARRIVED.has(a.state));
  const beforeTransport = open && (!a || BEFORE_TRANSPORT.has(a.state));
  const det = detection.forIncident(ref);

  const [sector, hospital] = await Promise.all([
    beforeScene && chosenRef ? sectorFor(chosenRef) : null,
    beforeTransport ? hospitalFor(ref, actor, inc.patients ?? 1) : null,
  ]);

  const calls = callSummary(ref);
  const result = foresee({
    nowMs: now,
    incident: {
      ref, kind: inc.kind, priority: inc.priority, source: inc.source, reportedAt: inc.reportedAt,
      patients: inc.patients ?? 1, accessNote: row?.access_note ?? null, complaint: inc.complaint ?? null,
    },
    targetSec: TARGET[inc.priority] ?? null,
    dispatch,
    sector,
    hospital,
    signals: { queueGrowthPerMin: open ? queueGrowth(det) : null, camera: det?.cameras?.find((c) => c.primary)?.id ?? null },
    calls: { count: calls.count, facts: calls.facts },
  });

  return {
    ...result,
    value: {
      ...result.value,
      incidentRef: ref,
      at: nowIso(),
      closed: !open,
      // Closed: what was forecast no longer needs saying.
      items: open ? result.value.items.map((i) => ({ ...i, expectedAt: i.expectedAtMs ? new Date(i.expectedAtMs).toISOString() : null })) : [],
      headline: open ? result.value.headline : 'Incident closed',
    },
  };
}

// ── Into the alert centre ────────────────────────────────────────────────────

const announced = new Map();   // incidentRef → what was last said
const pendingCheck = new Map();

async function announce(ref) {
  const row = await incidents.incidentRow(pool, ref);
  if (!row || row.is_resting || row.is_seed || row.state === 'closed') return;
  if (row.priority !== 'P1' && row.priority !== 'P2') return;
  const f = await forecastFor(ref, null);
  const coming = f.value.items.filter((i) => i.likelihood !== 'on_track');
  if (!coming.length) return;
  // What is being said, not just which rows exist: Civil Defence joining the list is news.
  const sig = coming.map((i) => i.sig ?? i.key).sort().join('|');
  if (announced.get(ref) === sig) return;   // nothing new to say
  const first = !announced.has(ref);
  announced.set(ref, sig);
  remember(ref, row, f, coming);
  // Into the bell only — the forecast is read on its own page (AI advisory), not popped
  // over the map while the room is watching the response.
  raise({
    key: `foresight:${ref}:${sig}`, level: 'info', category: 'forecast', priority: row.priority, incidentRef: ref,
    popup: false, cooldownMs: 60_000,
    title: first
      ? `AI advisory — ${coming.length} alert${coming.length === 1 ? '' : 's'} likely on ${ref}`
      : `AI advisory updated — ${coming.length} alert${coming.length === 1 ? '' : 's'} now expected on ${ref}`,
    body: coming.slice(0, 3).map((i) => i.title).join(' · '),
    actions: [{ kind: 'open_advisory', label: 'Open the AI advisory', payload: { incidentRef: ref } }],
  });
}

// ── The advisory history — what the AI forecast for each incident, and when ──
//
// Every time the forecast changes, the version is kept: the AI advisory page shows the
// current one for a live incident and how it changed, like Replay does for the response.
// Kept across Restart PoC (the incidents are removed; the record of what was foreseen is
// the point), bounded, and gone on a server restart.

const history = new Map();      // incidentRef → { ref, kind, priority, complaint, source, reportedAt, versions[] }
const KEEP_INCIDENTS = 60;

function remember(ref, row, f, coming) {
  let h = history.get(ref);
  if (!h) {
    h = { ref, kind: row.kind, priority: row.priority, complaint: row.chief_complaint ?? null, source: row.source, reportedAt: row.reported_at ? new Date(row.reported_at).toISOString() : null, versions: [] };
    history.set(ref, h);
    if (history.size > KEEP_INCIDENTS) history.delete(history.keys().next().value);
  }
  h.priority = row.priority;
  const before = new Set((h.versions.at(-1)?.items ?? []).map((i) => i.sig ?? i.key));
  h.versions.push({
    at: f.value.at, headline: f.value.headline,
    items: f.value.items.map((i) => ({ ...i, isNew: h.versions.length > 0 && !before.has(i.sig ?? i.key) })),
    coming: coming.length,
  });
}

/** Every incident the AI has forecast for, newest first — the AI advisory page's list. */
export async function advisedIncidents() {
  const refs = [...history.keys()];
  const { rows } = refs.length
    ? await pool.query(`SELECT ref, state FROM incidents WHERE ref = ANY($1::text[])`, [refs])
    : { rows: [] };
  const state = new Map(rows.map((r) => [r.ref, r.state]));
  return [...history.values()].map((h) => ({
    ref: h.ref, kind: h.kind, priority: h.priority, complaint: h.complaint, source: h.source, reportedAt: h.reportedAt,
    versions: h.versions.length, lastAt: h.versions.at(-1)?.at ?? null, coming: h.versions.at(-1)?.coming ?? 0,
    state: state.get(h.ref) ?? 'removed',
    live: state.has(h.ref) && !['closed', 'cancelled', 'resolved_on_scene', 'non_emergency'].includes(state.get(h.ref)),
  })).sort((a, b) => Date.parse(b.lastAt ?? 0) - Date.parse(a.lastAt ?? 0));
}

/** How one incident's forecast changed, oldest first. */
export const advisoryHistory = (ref) => history.get(ref) ?? null;

/** Wait for the story to settle (the decision lands, the ambulance is named), then say it once. */
function soon(ref, delay = 2500) {
  if (!ref) return;
  clearTimeout(pendingCheck.get(ref));
  const t = setTimeout(() => {
    pendingCheck.delete(ref);
    announce(ref).catch((err) => logger.debug({ err: err.message, incident: ref }, '[foresight] advisory skipped'));
  }, delay);
  t.unref?.();
  pendingCheck.set(ref, t);
}

let wired = false;
export function wireForesight() {
  if (wired) return;
  wired = true;
  bus.on('decision:ready', ({ incidentRef }) => soon(incidentRef));
  bus.on('assignment:offer', ({ incident }) => soon(incident?.ref, 3500));
  bus.on('call:ended', ({ incidentRef }) => soon(incidentRef, 1200));
  bus.on('sim:reset', () => {
    for (const t of pendingCheck.values()) clearTimeout(t);
    pendingCheck.clear();
    announced.clear();
    hospitalPick.clear();
  });
}
