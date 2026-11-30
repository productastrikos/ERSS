/**
 * foresight — the alerts this incident is about to cause, said before they are raised.
 *
 * PURE. The alert centre (services/alerts.js) tells the room what has happened: a sector
 * that has just lost its last ambulance, an ED that has just filled, a target already
 * missed. Every one of those was visible a few minutes earlier in numbers the platform
 * already holds. This reads them and says which alerts are coming, how soon, on what basis
 * and what would head them off — so the duty officer acts while there is still something
 * to prevent.
 *
 * This is RULES over live state, not a trained model, and says so (`meta.rulesBased`). It
 * has no confidence number — docs/08 §1 forbids inventing one — so each item carries a
 * plain likelihood ("likely" when a rule's own threshold is crossed, "possible" when it is
 * close) and the figures behind it. It never states more than the inputs support.
 *
 * Inputs it is given and nothing else:
 *   dispatch   the chosen ambulance, whether it has left, and its predicted arrival
 *   sector     how many ambulances stay available in that sector once it is committed
 *   hospital   the nearest ED's load, with the inbound and this incident's patients added
 *   signals    what the camera measured (queue growth)
 *   calls      what 999 callers have added (trapped, fuel smell…)
 */

import { engineResult } from '../lib/result.js';

export const METHOD = 'foresight-rules-v1';

/** Vehicle length plus gap, metres — the standard figure for a queue's tail advancing. */
const METRES_PER_QUEUED_VEHICLE = 7.5;
/** How far upstream a rear-end shunt is expected to start: the camera-spacing figure in cluster.js, halved. */
const QUEUE_RISK_DISTANCE_M = 400;
/** The ED load at which services/alerts.js raises its own alert. */
const ED_ALERT_PCT = 85;

const mmss = (sec) => `${Math.floor(Math.max(0, sec) / 60)}:${String(Math.round(Math.max(0, sec)) % 60).padStart(2, '0')}`;
const minutes = (sec) => Math.max(1, Math.round(sec / 60));

/**
 * @param {object} p
 * @param {number} p.nowMs
 * @param {{ ref: string, kind: string, priority: string, source: string, reportedAt: string, patients: number, accessNote: string|null, complaint: string|null }} p.incident
 * @param {number} p.targetSec                      first-arrival target for the priority
 * @param {{ state: 'none'|'pending'|'assigned', dueAtMs: number|null, unitRef: string|null, callsign: string|null, arrivesAtMs: number|null }} p.dispatch
 * @param {{ ref: string, name: string, availableAfter: number, raised: boolean }|null} p.sector
 * @param {{ name: string, nowPct: number, projectedPct: number, inbound: number }|null} p.hospital
 * @param {{ queueGrowthPerMin: number|null, camera: string|null }} p.signals
 * @param {{ count: number, facts: { trapped: number, fuel: boolean, fire: boolean, notBreathing: boolean, heavyBleeding: boolean }|null }} p.calls
 */
export function foresee({ nowMs, incident, targetSec, dispatch, sector, hospital, signals, calls }) {
  const items = [];
  const reportedMs = Date.parse(incident.reportedAt);
  const leavesAtMs = dispatch.state === 'assigned' ? nowMs : (dispatch.dueAtMs ?? nowMs);

  // ── 1 · The response target ────────────────────────────────────────────────
  if (dispatch.arrivesAtMs != null && targetSec) {
    const projectedSec = Math.round((dispatch.arrivesAtMs - reportedMs) / 1000);
    const margin = targetSec - projectedSec;
    const unit = dispatch.callsign ?? dispatch.unitRef ?? 'The ambulance';
    if (margin < 0) {
      items.push({
        key: 'response-target', category: 'breach', tone: 'bad', likelihood: 'likely',
        expectedAtMs: reportedMs + targetSec * 1000,
        title: `Response target will be missed by ${mmss(-margin)}`,
        detail: `${unit} is projected on scene ${mmss(projectedSec)} after the call; the ${incident.priority} target is ${mmss(targetSec)}.`,
        basis: [{ label: 'Projected on scene', value: mmss(projectedSec) }, { label: `${incident.priority} target`, value: mmss(targetSec) }],
        suggest: 'Add the nearest rapid-response unit now rather than after the breach alert.',
      });
    } else if (margin <= targetSec * 0.15) {
      items.push({
        key: 'response-target', category: 'breach', tone: 'warn', likelihood: 'possible',
        expectedAtMs: reportedMs + targetSec * 1000,
        title: `Response target is tight — ${mmss(margin)} to spare`,
        detail: `${unit} is projected on scene ${mmss(projectedSec)} after the call against a ${mmss(targetSec)} target. Any traffic delay turns this into a breach alert.`,
        basis: [{ label: 'Projected on scene', value: mmss(projectedSec) }, { label: `${incident.priority} target`, value: mmss(targetSec) }],
        suggest: null,
      });
    } else {
      items.push({
        key: 'response-target', category: 'breach', tone: 'good', likelihood: 'on_track',
        expectedAtMs: dispatch.arrivesAtMs,
        title: `No breach expected — ${mmss(margin)} inside the target`,
        detail: `${unit} is projected on scene ${mmss(projectedSec)} after the call against a ${mmss(targetSec)} ${incident.priority} target.`,
        basis: [{ label: 'Projected on scene', value: mmss(projectedSec) }, { label: `${incident.priority} target`, value: mmss(targetSec) }],
        suggest: null,
      });
    }
  }

  // ── 2 · Coverage ───────────────────────────────────────────────────────────
  if (sector && sector.availableAfter === 0) {
    const unit = dispatch.callsign ?? dispatch.unitRef ?? 'The ambulance';
    items.push({
      key: 'coverage-drop', category: 'coverage', tone: 'warn', likelihood: 'likely',
      expectedAtMs: leavesAtMs,
      raised: sector.raised,
      title: `${sector.name} will have no available ambulance`,
      detail: `${unit} is the last available ambulance in the sector. The moment it is committed, the next call there waits for a unit from outside.`,
      basis: [{ label: 'Available once committed', value: '0' }, { label: 'Sector', value: sector.name }],
      suggest: 'Move a spare ambulance from a neighbouring sector into it as this one leaves.',
    });
  }

  // ── 3 · Hospital load ──────────────────────────────────────────────────────
  if (hospital && hospital.projectedPct >= ED_ALERT_PCT - 7) {
    const hot = hospital.projectedPct >= ED_ALERT_PCT;
    items.push({
      key: 'hospital-load', category: 'hospital', tone: hot ? 'warn' : 'info', likelihood: hot ? 'likely' : 'possible',
      expectedAtMs: null, when: 'when the crew starts transport',
      title: `${hospital.name} ED will be at ${hospital.projectedPct}% when this patient arrives`,
      detail: `It is at ${hospital.nowPct}% now with ${hospital.inbound} ambulance${hospital.inbound === 1 ? '' : 's'} inbound; ${incident.patients} more ${incident.patients === 1 ? 'patient' : 'patients'} takes it to ${hospital.projectedPct}% (alert at ${ED_ALERT_PCT}%).`,
      basis: [{ label: 'Destination', value: 'hospital engine pick' }, { label: 'ED now', value: `${hospital.nowPct}%` }, { label: 'Projected', value: `${hospital.projectedPct}%` }],
      suggest: 'The hospital engine re-checks every ED when transport starts and steers the patient elsewhere if the case allows.',
    });
  }

  // The receiving ED is told what is coming, automatically, when transport starts (services/prealert.js).
  if (incident.priority === 'P1') {
    items.push({
      key: 'prealert', category: 'hospital', tone: 'info', likelihood: 'likely',
      expectedAtMs: null, when: 'when the crew starts transport',
      title: `Hospital pre-alert will be sent${hospital ? ` to ${hospital.name}` : ''}`,
      detail: 'The platform sends it by itself the moment the crew leaves for hospital, so the resus team is ready before the ambulance arrives.',
      basis: [{ label: 'Trigger', value: 'transport starts' }, { label: 'Priority', value: 'P1' }],
      suggest: null,
    });
  }

  // ── 4 · The queue behind the obstruction ───────────────────────────────────
  if (signals.queueGrowthPerMin && signals.queueGrowthPerMin >= 6) {
    const mPerMin = signals.queueGrowthPerMin * METRES_PER_QUEUED_VEHICLE;
    const minToTail = QUEUE_RISK_DISTANCE_M / mPerMin;
    items.push({
      key: 'queue-secondary', category: 'secondary', tone: 'warn', likelihood: signals.queueGrowthPerMin >= 10 ? 'likely' : 'possible',
      expectedAtMs: nowMs + minToTail * 60_000,
      title: 'A second collision is likely at the tail of the queue',
      detail: `The queue is growing ${Math.round(mPerMin)} m a minute behind the obstruction and will reach ${QUEUE_RISK_DISTANCE_M} m in about ${minutes(minToTail * 60)} min — traffic still approaching at speed is where rear-end shunts start.`,
      basis: [
        { label: 'Queue growth', value: `+${signals.queueGrowthPerMin} vehicles/min${signals.camera ? ` (${signals.camera})` : ''}` },
        { label: 'Tail advances', value: `${Math.round(mPerMin)} m/min` },
      ],
      suggest: 'Ask RTA for queue-warning signs on the approach, and keep a second ambulance in reach.',
    });
  }

  // ── 5 · More callers ───────────────────────────────────────────────────────
  if (incident.source === 'sensor' && signals.queueGrowthPerMin && signals.queueGrowthPerMin >= 6) {
    const expected = Math.min(8, 1 + Math.round(signals.queueGrowthPerMin / 4));
    const more = Math.max(0, expected - (calls.count ?? 0));
    if (more > 0) {
      items.push({
        key: 'more-calls', category: 'duplicate', tone: 'info', likelihood: 'likely',
        expectedAtMs: nowMs + 3 * 60_000,
        title: `About ${more} more 999 ${more === 1 ? 'call' : 'calls'} about this incident`,
        detail: 'Motorists stuck in the queue will phone it in. The AI answers each one, links it to this incident by location and time, and opens no second job — no second ambulance goes.',
        basis: [{ label: 'Queue growth', value: `+${signals.queueGrowthPerMin} vehicles/min` }, { label: 'Calls so far', value: String(calls.count ?? 0) }],
        suggest: null,
      });
    }
  }

  // ── 6 · Other agencies ─────────────────────────────────────────────────────
  const f = calls.facts;
  const agencies = [];
  const reasons = [];
  if (incident.kind === 'rta') { agencies.push('Police', 'RTA'); reasons.push('collision with lanes blocked: scene safety and diversion'); }
  if (incident.kind === 'fire_related' || f?.fire) { agencies.push('Civil Defence'); reasons.push('fire on scene'); }
  if (f?.trapped || /trapped|entrap|pinned/i.test(incident.complaint ?? '')) { agencies.push('Civil Defence'); reasons.push('a driver is trapped: extrication'); }
  if (f?.fuel) { agencies.push('Civil Defence'); reasons.push('fuel on the road: fire standby'); }
  if (agencies.length) {
    const unique = [...new Set(agencies)];
    const fromCall = Boolean(f?.trapped || f?.fuel);
    items.push({
      // The agencies are part of what is being said: a caller adding Civil Defence is news.
      key: 'agencies', sig: `agencies:${unique.join('+')}`, category: 'agency', tone: fromCall ? 'bad' : 'info', likelihood: 'likely',
      expectedAtMs: nowMs + 90_000,
      title: `${unique.join(' + ')} will be asked to attend`,
      detail: `${reasons.join('; ')}${fromCall ? ' — added by what the caller reported' : ''}.`,
      basis: unique.map((a) => ({ label: a, value: 'to be notified' })),
      suggest: fromCall ? 'Request Civil Defence extrication now; the caller has confirmed the driver cannot get out.' : null,
    });
  }

  // Soonest first; "when X happens" items (no time) after the timed ones; the all-clear last.
  const rank = (i) => (i.likelihood === 'on_track' ? 3 : i.expectedAtMs == null ? 2 : 0);
  items.sort((a, b) => rank(a) - rank(b) || (a.expectedAtMs ?? 0) - (b.expectedAtMs ?? 0));

  const coming = items.filter((i) => i.likelihood !== 'on_track').length;
  return engineResult({
    value: {
      items,
      comingCount: coming,
      headline: coming === 0 ? 'No further alerts expected' : `${coming} alert${coming === 1 ? '' : 's'} likely as this incident develops`,
    },
    unit: null,
    confidence: null,
    window: { from: incident.reportedAt, to: new Date(nowMs).toISOString() },
    inputs: [
      { source: 'dispatch decision (live)', rows: dispatch.state === 'none' ? 0 : 1 },
      { source: 'sector availability', rows: sector ? 1 : 0 },
      { source: 'hospital ED load', rows: hospital ? 1 : 0 },
      { source: 'camera signals', rows: signals.queueGrowthPerMin ? 1 : 0 },
      { source: '999 calls on this incident', rows: calls.count ?? 0 },
    ],
    factors: items.map((i) => ({ name: i.key, contribution: 1 / Math.max(1, items.length), direction: i.tone === 'good' ? 'down' : 'up', detail: i.title })),
    method: METHOD,
    caveats: ['Rule-based projection from live state, not a trained model', 'Traffic, hospital load and handset location are simulated in this build'],
    meta: { rulesBased: true },
  });
}
