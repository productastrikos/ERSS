/**
 * secondReport — is this 999 call about an incident the platform already has?
 *
 * PURE. A camera raises a collision; ninety seconds later a motorist who drove past dials
 * 999. Without this the call-taker opens a second incident, a second ambulance is offered
 * and the room reads one road crash as two. This decides, from where the handset is and
 * when it rang, whether the call joins the incident already open — and shows every number it
 * used, so "why did the AI treat that as the same incident?" is answered on screen.
 *
 * This is RULES, not a model, and says so (`meta.rulesBased`). Its confidence is null by
 * design: docs/08 §1 forbids inventing one for a lookup. The thresholds are published in
 * the result.
 */

import { engineResult } from '../lib/result.js';
import { metresBetween } from './cluster.js';

export const METHOD = 'same-incident-link-v1';

export const RULES = Object.freeze({
  /** A handset fix is good to tens of metres; a camera frame to a few. */
  radiusM: 250,
  /** A second call about the same crash comes within minutes, rarely after half an hour. */
  windowSec: 1800,
});

/** What a caller's first sentence is taken to mean, as the incident kinds it can be. */
export const KINDS_FOR = {
  collision: ['rta'],
  pedestrian: ['rta'],
  fire: ['fire_related', 'rta'],
  collapse: ['cardiac_arrest', 'cardiac', 'medical_general'],
};

/**
 * @param {object} p
 * @param {{ ref: string, kind: string, lng: number, lat: number, reportedAt: string, source: string }} p.incident
 * @param {{ lng: number, lat: number, receivedAt: string, what: string|null }} p.call
 * @param {Partial<typeof RULES>} [p.rules]
 */
export function linkReports({ incident, call, rules = {} }) {
  const r = { ...RULES, ...rules };
  const distanceM = Math.round(metresBetween([incident.lng, incident.lat], [call.lng, call.lat]));
  const apartSec = Math.max(0, Math.round((Date.parse(call.receivedAt) - Date.parse(incident.reportedAt)) / 1000));
  const kinds = call.what ? (KINDS_FOR[call.what] ?? []) : [];
  const kindOk = kinds.length === 0 || kinds.includes(incident.kind);

  const nearOk = distanceM <= r.radiusM;
  const timeOk = apartSec <= r.windowSec;
  const linked = nearOk && timeOk && kindOk;

  const factors = [
    { label: 'Distance', value: `${distanceM} m from the ${incident.source === 'sensor' ? 'camera event' : 'incident'}`, ok: nearOk, rule: `within ${r.radiusM} m` },
    { label: 'Time apart', value: apartSec < 120 ? `${apartSec} s after it was raised` : `${Math.round(apartSec / 60)} min after it was raised`, ok: timeOk, rule: `within ${Math.round(r.windowSec / 60)} min` },
    { label: 'What it is', value: call.what ? `caller describes a ${call.what}` : 'caller has not said yet', ok: kindOk, rule: 'same kind of emergency' },
  ];

  return engineResult({
    value: { linked, distanceM, apartSec, factors, rules: r, incidentRef: incident.ref },
    unit: null,
    confidence: null,
    window: { from: incident.reportedAt, to: call.receivedAt },
    inputs: [
      { source: 'incident (live)', rows: 1 },
      { source: 'handset location (simulated AML)', rows: 1 },
    ],
    factors: factors.map((f) => ({ name: f.label, contribution: 1 / factors.length, direction: f.ok ? 'up' : 'down', detail: `${f.value} — rule: ${f.rule}` })),
    method: METHOD,
    caveats: ['Rule-based match, not a model', 'Handset location is simulated in this build'],
    meta: { rulesBased: true },
  });
}
