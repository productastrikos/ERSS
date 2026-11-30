/**
 * The AI advisory for PAST incidents — what the AI would have forecast at dispatch, against
 * what happened. The AI advisory page's equivalent of Replay.
 *
 * For any incident already in the record, the live engine (engines/foresight.js) is re-run
 * with only what was known when the ambulance was sent: the priority, the kind, the
 * complaint, and the ETA quoted at that moment (assignments.eta_predicted_at). Each item it
 * would have said is then checked against the outcome the record holds: the arrival time
 * against the target, the hospital pre-alert, the agencies notified. What the record cannot
 * check (the ED's load then, the queue behind a crash) is said so, never guessed.
 */

import { pool, one } from '../lib/db.js';
import { jurisdiction } from '../config/jurisdiction.js';
import { foresee } from '../engines/foresight.js';

const TARGET = Object.fromEntries(jurisdiction.priorities.map((p) => [p.code, p.targetSec]));
const CLOSED_STATES = `('closed','resolved_on_scene','cancelled','non_emergency')`;

const mmss = (s) => (s == null ? '—' : `${Math.floor(Math.abs(s) / 60)}:${String(Math.abs(Math.round(s)) % 60).padStart(2, '0')}`);
const iso = (v) => (v ? new Date(v).toISOString() : null);

/** Past P1/P2 incidents with a dispatch and an arrival on record, newest first. */
export async function pastAdvisories({ limit = 40, priority = null } = {}) {
  const { rows } = await pool.query(
    `SELECT i.ref, i.kind, i.priority::text AS priority, i.chief_complaint AS complaint, i.source, i.reported_at,
            z.name AS zone_name, u.callsign,
            EXTRACT(EPOCH FROM i.first_onscene_at - i.reported_at)::int AS response_sec
       FROM incidents i
       JOIN assignments a ON a.incident_id = i.id AND a.is_primary
       JOIN units u ON u.id = a.unit_id
       LEFT JOIN zones z ON z.id = i.zone_id
      WHERE i.state IN ${CLOSED_STATES} AND i.priority IN ('P1','P2')
        AND i.first_onscene_at IS NOT NULL AND a.eta_predicted_at IS NOT NULL
        AND ($2::text IS NULL OR i.priority::text = $2)
      ORDER BY i.reported_at DESC LIMIT $1`,
    [Math.min(Math.max(Number(limit) || 40, 1), 100), priority],
  );
  return rows.map((r) => ({
    ref: r.ref, kind: r.kind, priority: r.priority, complaint: r.complaint, source: r.source,
    reportedAt: iso(r.reported_at), zoneName: r.zone_name, callsign: r.callsign,
    responseSec: r.response_sec, targetSec: TARGET[r.priority] ?? null,
    withinTarget: TARGET[r.priority] != null ? r.response_sec <= TARGET[r.priority] : null,
  }));
}

/** The forecast at dispatch for one past incident, each item checked against the record. */
export async function retroForecast(ref) {
  const inc = await one(
    `SELECT i.id, i.ref, i.kind, i.priority::text AS priority, i.source, i.reported_at, i.patients_count AS patients,
            i.access_note, i.chief_complaint, i.first_onscene_at, i.closed_at, z.name AS zone_name
       FROM incidents i LEFT JOIN zones z ON z.id = i.zone_id WHERE i.ref = $1`, [ref]);
  if (!inc?.first_onscene_at) return null;
  const a = await one(
    `SELECT a.offered_at, a.onscene_at, a.transporting_at, a.at_hospital_at, a.eta_predicted_at,
            u.ref AS unit_ref, u.callsign, h.name AS hospital
       FROM assignments a JOIN units u ON u.id = a.unit_id LEFT JOIN hospitals h ON h.id = a.hospital_id
      WHERE a.incident_id = $1 AND a.is_primary ORDER BY a.offered_at LIMIT 1`, [inc.id]);
  if (!a?.eta_predicted_at) return null;
  const [{ rows: agencyRows }, prealert] = await Promise.all([
    pool.query(
      `SELECT ag.code, ag.name, n.notified_at FROM agency_notifications n JOIN agencies ag ON ag.id = n.agency_id
        WHERE n.incident_id = $1 ORDER BY n.notified_at`, [inc.id]),
    one('SELECT MIN(prealert_sent_at) AS at FROM patients WHERE incident_id = $1', [inc.id]).catch(() => null),
  ]);

  const atMs = Date.parse(a.offered_at);
  const reportedAt = iso(inc.reported_at);
  const result = foresee({
    nowMs: atMs,
    incident: {
      ref, kind: inc.kind, priority: inc.priority, source: inc.source, reportedAt,
      patients: inc.patients || 1, accessNote: inc.access_note, complaint: inc.chief_complaint,
    },
    targetSec: TARGET[inc.priority] ?? null,
    dispatch: { state: 'assigned', dueAtMs: null, unitRef: a.unit_ref, callsign: a.callsign, arrivesAtMs: Date.parse(a.eta_predicted_at) },
    sector: null,
    // The ED's load at the time is not on record: the destination is named, the load rule stays silent.
    hospital: a.hospital ? { name: a.hospital, nowPct: 0, projectedPct: 0, inbound: 0 } : null,
    signals: { queueGrowthPerMin: null, camera: null },
    calls: { count: 0, facts: null },
  });

  const target = TARGET[inc.priority] ?? null;
  const actualSec = Math.round((Date.parse(inc.first_onscene_at) - Date.parse(inc.reported_at)) / 1000);
  const agencies = agencyRows.map((r) => r.name ?? r.code);

  const outcome = (item) => {
    if (item.key === 'response-target') {
      const breached = target != null && actualSec > target;
      const saidLate = item.likelihood !== 'on_track';
      return {
        verdict: saidLate === breached ? 'right' : 'wrong',
        text: `Arrived ${mmss(actualSec)} after the call — ${breached ? `${mmss(actualSec - target)} past` : `${mmss(target - actualSec)} inside`} the ${inc.priority} target. The AI said ${saidLate ? 'it would be late' : 'on time'}.`,
      };
    }
    if (item.key === 'prealert') {
      if (prealert?.at) return { verdict: 'right', text: `Pre-alert sent${a.hospital ? ` to ${a.hospital}` : ''} at ${iso(prealert.at).slice(11, 19)} UTC.` };
      if (a.transporting_at) return { verdict: 'partly', text: `Patient taken to ${a.hospital ?? 'hospital'}; no pre-alert is on record.` };
      return { verdict: 'wrong', text: 'No transport — treated on scene, so no pre-alert went.' };
    }
    if (item.key === 'agencies') {
      if (!agencies.length) return { verdict: 'wrong', text: 'No other agency was notified.' };
      const asked = item.title.match(/^(.*) will be asked/)?.[1]?.split(' + ') ?? [];
      const known = agencyRows.map((r) => `${r.name ?? ''} ${r.code ?? ''}`.toLowerCase());
      const got = asked.filter((x) => known.some((g) => g.includes(x.toLowerCase().split(' ')[0])));
      return { verdict: asked.length && got.length === asked.length ? 'right' : got.length ? 'partly' : 'wrong', text: `Notified: ${agencies.join(', ')}.` };
    }
    return { verdict: 'unknown', text: 'Not checkable from the record.' };
  };

  const items = result.value.items.map((i) => ({
    ...i, expectedAt: i.expectedAtMs ? iso(i.expectedAtMs) : null, outcome: outcome(i),
  }));
  const checked = items.filter((i) => i.outcome.verdict !== 'unknown');

  return {
    ...result,
    value: {
      ...result.value,
      incidentRef: ref, at: iso(atMs), closed: true, retro: true, items,
      incident: { ref, kind: inc.kind, priority: inc.priority, complaint: inc.chief_complaint, source: inc.source, zoneName: inc.zone_name, reportedAt },
      score: {
        right: checked.filter((i) => i.outcome.verdict === 'right').length,
        partly: checked.filter((i) => i.outcome.verdict === 'partly').length,
        checked: checked.length,
      },
      timeline: [
        { label: 'Call received', at: reportedAt },
        { label: `${a.callsign ?? a.unit_ref} dispatched — the forecast is issued here`, at: iso(a.offered_at), key: true },
        { label: 'ETA quoted at dispatch', at: iso(a.eta_predicted_at) },
        { label: 'On scene', at: iso(a.onscene_at) },
        ...(a.transporting_at ? [{ label: `Transporting${a.hospital ? ` to ${a.hospital}` : ''}`, at: iso(a.transporting_at) }] : []),
        ...(a.at_hospital_at ? [{ label: 'At hospital', at: iso(a.at_hospital_at) }] : []),
        ...agencyRows.map((r) => ({ label: `${r.name ?? r.code} notified`, at: iso(r.notified_at) })),
        { label: 'Closed', at: iso(inc.closed_at) },
      ].filter((x) => x.at).sort((x, y) => Date.parse(x.at) - Date.parse(y.at)),
    },
    caveats: [...result.caveats, 'rebuilt from the record: re-run with what was known at dispatch, then checked against what happened'],
  };
}
