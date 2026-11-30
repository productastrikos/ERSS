/**
 * cluster — several incidents on one stretch of road at one time, recognised as one event.
 *
 * PURE. A collision, the car that caught fire behind it and the shunt in the queue they
 * caused are three incidents to a call-taker and one event to the service: the same
 * ambulances, the same hospitals, the same road closure. This groups them, so the room is
 * shown one picture and the rest of the platform can plan across them (hospital load, the
 * second ambulance, one Civil Defence alert carrying the whole scene).
 *
 * Single-linkage over distance and time: two incidents join when they are within
 * `linkRadiusM` of each other and were reported within `linkWindowSec` of each other, and a
 * group is everything reachable through such links. A chain along a road is one event even
 * when its two ends are further apart than the radius — which is how a collision and the
 * tail of its queue actually look.
 *
 * This is RULES, not a model, and says so (`meta.rulesBased`). Its confidence is null by
 * design: docs/08 §1 forbids inventing one for a lookup. The thresholds are published in
 * the result so "why did this become a major incident?" is answered on screen.
 */

import { engineResult } from '../lib/result.js';

export const METHOD = 'single-linkage-space-time-v1';

export const DEFAULTS = Object.freeze({
  /** Two incidents this close are at the same scene, by road-camera spacing. */
  linkRadiusM: 800,
  /** …and this close in time: a shunt twenty minutes later is a queue, not a coincidence. */
  linkWindowSec: 1200,
  /** Three incidents at once, or this many patients, is what the service calls major. */
  majorIncidents: 3,
  majorPatients: 5,
});

const toRad = (d) => (d * Math.PI) / 180;

/** Great-circle metres between two [lng, lat] points. */
export function metresBetween(a, b) {
  const dLat = toRad(b[1] - a[1]);
  const dLng = toRad(b[0] - a[0]);
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a[1])) * Math.cos(toRad(b[1])) * Math.sin(dLng / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.min(1, Math.sqrt(s)));
}

/**
 * @param {object} p
 * @param {Array<{ ref: string, lng: number, lat: number, reportedAt: string, patients: number, priority: string, kind: string }>} p.incidents  live incidents
 * @param {Partial<typeof DEFAULTS>} [p.rules]
 * @param {{ from: string, to: string }} p.window
 */
export function clusterIncidents({ incidents, rules = {}, window }) {
  const r = { ...DEFAULTS, ...rules };
  const parent = incidents.map((_, i) => i);
  const find = (i) => { let x = i; while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
  const union = (a, b) => { parent[find(a)] = find(b); };

  for (let i = 0; i < incidents.length; i++) {
    for (let j = i + 1; j < incidents.length; j++) {
      const a = incidents[i];
      const b = incidents[j];
      const apart = Math.abs(Date.parse(a.reportedAt) - Date.parse(b.reportedAt)) / 1000;
      if (apart > r.linkWindowSec) continue;
      if (metresBetween([a.lng, a.lat], [b.lng, b.lat]) <= r.linkRadiusM) union(i, j);
    }
  }

  const groups = new Map();
  incidents.forEach((inc, i) => {
    const root = find(i);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(inc);
  });

  const clusters = [...groups.values()]
    .filter((members) => members.length >= 2)
    .map((members) => {
      const ordered = [...members].sort((a, b) => a.reportedAt.localeCompare(b.reportedAt) || a.ref.localeCompare(b.ref));
      const centre = [
        ordered.reduce((s, m) => s + m.lng, 0) / ordered.length,
        ordered.reduce((s, m) => s + m.lat, 0) / ordered.length,
      ];
      let spreadM = 0;
      for (let i = 0; i < ordered.length; i++) {
        for (let j = i + 1; j < ordered.length; j++) {
          spreadM = Math.max(spreadM, metresBetween([ordered[i].lng, ordered[i].lat], [ordered[j].lng, ordered[j].lat]));
        }
      }
      const radiusM = Math.max(...ordered.map((m) => metresBetween(centre, [m.lng, m.lat])));
      const patients = ordered.reduce((s, m) => s + (m.patients ?? 1), 0);
      const major = ordered.length >= r.majorIncidents || patients >= r.majorPatients;
      return {
        refs: ordered.map((m) => m.ref),
        centre,
        radiusM: Math.round(radiusM),
        spreadM: Math.round(spreadM),
        count: ordered.length,
        patients,
        kinds: [...new Set(ordered.map((m) => m.kind))],
        topPriority: ordered.map((m) => m.priority).sort()[0],
        firstAt: ordered[0].reportedAt,
        lastAt: ordered[ordered.length - 1].reportedAt,
        level: major ? 'major' : 'linked',
        why: major
          ? (ordered.length >= r.majorIncidents
            ? `${ordered.length} incidents within ${Math.round(spreadM)} m`
            : `${patients} patients across ${ordered.length} incidents`)
          : `${ordered.length} incidents within ${Math.round(spreadM)} m`,
      };
    })
    .sort((a, b) => a.firstAt.localeCompare(b.firstAt));

  return engineResult({
    value: { clusters, rules: r },
    unit: null,
    confidence: null,
    window,
    inputs: [{ source: 'incidents (live)', rows: incidents.length }],
    factors: [
      { name: 'linkRadiusM', contribution: 0.5, direction: 'up', detail: `linked within ${r.linkRadiusM} m` },
      { name: 'linkWindowSec', contribution: 0.5, direction: 'up', detail: `and within ${Math.round(r.linkWindowSec / 60)} min` },
    ],
    method: METHOD,
    caveats: ['Rule-based grouping, not a model'],
    meta: { rulesBased: true },
  });
}
