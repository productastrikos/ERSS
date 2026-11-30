/**
 * eventPlan — medical cover for a planned mass gathering. PURE.
 *
 * Given an event (data/reference/events.js), the call history around the venue and the
 * stations and hospitals nearby, it answers the four questions an ambulance service asks
 * before a big night:
 *
 *   1. CROWD     how dense each viewing area gets, slot by slot (Fruin level of service,
 *                engines/crowd.js), and which exits run over capacity on the way out;
 *   2. PATIENTS  how many people will need care, and when — a patient-presentation rate
 *                per thousand attendees, raised by the event's named risk factors;
 *   3. RESOURCES how many ambulances and posts that load needs;
 *   4. POSTS     WHERE to stand them, phase by phase (build-up, peak, egress) — a greedy
 *                maximum-coverage pick over the permitted sites, weighting predicted crowd
 *                demand, exit choke points and historical call hotspots — and which
 *                posts move between phases.
 *
 * Every number is a rule over stated inputs; the result never carries an invented
 * confidence (confidence: null, meta.rulesBased). The rates are planning figures from the
 * mass-gathering literature, named in the caveats, not a model trained on Dubai events.
 */

import { engineResult } from '../lib/result.js';
import { classifyDensity, chokePoint } from './crowd.js';

export const METHOD = 'event-cover-v1';

/** Planning figures. Named so the panel can show them. */
export const RATES = {
  /** Patient presentations per 1,000 attendees for an outdoor gathering, before risk factors. */
  pprPer1000: 0.8,
  /** Share of presentations that need an ambulance to hospital. */
  transportShare: 0.08,
  /** Hours an ambulance is out of the event per transport (crowd, closures, handover, return). */
  cycleHours: 1.5,
  /** Attendees per staging post (one post per this many people, plus one). */
  perPost: 45_000,
  maxPosts: 7,
  /** Walking speed of a bike / foot team through a dense crowd, m/s — sets the reach. */
  crowdSpeedMps: 1.9,
  /** Straight line to road distance, and road speed with closures, for the hospital run. */
  roadFactor: 1.35,
  roadKmh: 40,
};

/** How much a crowd at each level of service draws on the medical cover. */
const LOS_WEIGHT = { A: 0.6, B: 0.8, C: 1, D: 1.3, E: 1.7, F: 2.2 };

const SLOT_MIN = 15;
/** A post must add at least this share of demand to be worth a crew. */
const MIN_GAIN = 0.03;

const gstClock = (iso) => new Date(Date.parse(iso) + 4 * 3600_000).toISOString().slice(11, 16);

// ── Geometry ─────────────────────────────────────────────────────────────────

export function metres(a, b) {
  const R = 6_371_000;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const s = Math.sin(dLat / 2) ** 2 + Math.cos((a.lat * Math.PI) / 180) * Math.cos((b.lat * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}

// ── 1. The crowd ─────────────────────────────────────────────────────────────

/** Share of the attendance on site `min` minutes from the focus moment. */
export function onSite(profile, min) {
  if (min <= profile[0][0]) return profile[0][1];
  for (let i = 1; i < profile.length; i++) {
    const [m1, v1] = profile[i];
    const [m0, v0] = profile[i - 1];
    if (min <= m1) return v0 + ((v1 - v0) * (min - m0)) / (m1 - m0);
  }
  return profile.at(-1)[1];
}

export function phaseOf(event, min) {
  if (min >= event.egress.fromMin) return 'egress';
  if (min >= -90) return 'peak';
  return 'buildup';
}

/** The slot-by-slot picture: attendance, each area's density and level of service. */
export function timeline(event) {
  const focus = Date.parse(event.focusAt);
  const from = Math.round((Date.parse(event.opensAt) - focus) / 60_000);
  const to = Math.round((Date.parse(event.endsAt) - focus) / 60_000);
  const slots = [];
  for (let m = from; m <= to; m += SLOT_MIN) {
    const share = onSite(event.profile, m);
    const people = Math.round(event.attendance * share);
    slots.push({
      min: m,
      at: new Date(focus + m * 60_000).toISOString(),
      phase: phaseOf(event, m),
      people,
      zones: event.zones.map((z) => {
        const persons = Math.round(people * z.share);
        const density = persons / z.areaM2;
        return { ref: z.ref, persons, density: +density.toFixed(3), los: classifyDensity(density).band };
      }),
    });
  }
  return slots;
}

/** The exits during the first 45 minutes of egress — the surge. */
export function egressLoad(event) {
  const leaving = event.attendance * onSite(event.profile, event.egress.fromMin) * event.egress.shareInFirst45;
  return event.exits.map((x) => {
    const inflow = (leaving * x.share) / (45 * 60);
    const c = chokePoint({ widthM: x.widthM, inflowPersonsPerSec: inflow });
    return { ref: x.ref, name: x.name, lng: x.lng, lat: x.lat, widthM: x.widthM, inflowPerSec: +inflow.toFixed(1), ...c };
  });
}

// ── 2. The patients ──────────────────────────────────────────────────────────

export function patientLoad(event, slots) {
  const multiplier = event.risks.reduce((m, r) => m * r.multiplier, 1);
  const presentations = Math.round((event.attendance / 1000) * RATES.pprPer1000 * multiplier);
  const transports = Math.max(1, Math.round(presentations * RATES.transportShare));
  // Spread the load across the night in proportion to the people on site, with the egress
  // surge counted half again — the crush on the way out is when the falls and faints come.
  const w = slots.map((s) => s.people * (s.phase === 'egress' ? 1.5 : 1));
  const total = w.reduce((a, b) => a + b, 0) || 1;
  const perSlot = w.map((x) => (presentations * x) / total);
  const perHour = perSlot.map((_, i) => perSlot.slice(i, i + 60 / SLOT_MIN).reduce((a, b) => a + b, 0));
  const peakIdx = perHour.indexOf(Math.max(...perHour));
  const peakPerHour = Math.round(perHour[peakIdx]);
  return {
    presentations, transports, multiplier: +multiplier.toFixed(2), peakPerHour,
    peakAt: slots[peakIdx]?.at ?? null,
    curve: slots.map((s, i) => ({ at: s.at, perHour: +perHour[i].toFixed(1) })),
  };
}

// ── 3. The resources ─────────────────────────────────────────────────────────

export function resources(event, patients, peakSlot) {
  const peakTransportsPerHour = (patients.peakPerHour * RATES.transportShare);
  const ambulances = Math.max(2, Math.ceil(peakTransportsPerHour * RATES.cycleHours) + 1);
  const hotZones = peakSlot.zones.filter((z) => ['E', 'F'].includes(z.los)).length;
  const posts = Math.min(event.sites.length, RATES.maxPosts, Math.max(2, Math.round(event.attendance / RATES.perPost) + 1));
  return { ambulances, posts, bikeTeams: Math.max(2, hotZones * 2), treatmentTents: Math.max(1, Math.ceil(event.attendance / 100_000)) };
}

// ── 4. The posts ─────────────────────────────────────────────────────────────

/**
 * What each phase asks to be covered, as weighted points. Crowd, exits and history are
 * normalised separately and then mixed, so a busy history cannot drown the crowd that
 * is actually coming, and vice versa.
 */
export function demandPoints(event, slots, exits, hotspots, phase) {
  const inPhase = slots.filter((s) => s.phase === phase);
  const top = inPhase.reduce((b, s) => (s.people > (b?.people ?? -1) ? s : b), null);
  const mix = phase === 'egress' ? { crowd: 0.4, exits: 0.4, history: 0.2 } : { crowd: 0.7, exits: 0, history: 0.3 };

  const crowd = (top?.zones ?? []).map((z) => {
    const zone = event.zones.find((x) => x.ref === z.ref);
    return { kind: 'crowd', ref: z.ref, name: zone.name, lng: zone.lng, lat: zone.lat, raw: z.persons * LOS_WEIGHT[z.los], los: z.los };
  });
  const ex = mix.exits ? exits.map((x) => ({ kind: 'exit', ref: x.ref, name: x.name, lng: x.lng, lat: x.lat, raw: x.inflowPerSec * (x.exceeded ? 2 : 1) })) : [];
  const hist = hotspots.map((h, i) => ({ kind: 'history', ref: `H-${i}`, name: 'Call hotspot', lng: h.lng, lat: h.lat, raw: h.calls + h.urgent }));

  const norm = (arr, share) => {
    const sum = arr.reduce((a, p) => a + p.raw, 0);
    return sum ? arr.map((p) => ({ ...p, weight: (share * p.raw) / sum })) : [];
  };
  return { atPeak: top, points: [...norm(crowd, mix.crowd), ...norm(ex, mix.exits), ...norm(hist, mix.history)] };
}

/** Greedy maximum coverage: each pick takes the site that covers the most still-uncovered demand. */
export function pickPosts(sites, points, k, reachM) {
  const covered = new Set();
  const chosen = [];
  for (let n = 0; n < k; n++) {
    let best = null;
    for (const s of sites) {
      if (chosen.some((c) => c.ref === s.ref)) continue;
      const near = points.filter((p) => !covered.has(p) && metres(s, p) <= reachM);
      const gain = near.reduce((a, p) => a + p.weight, 0);
      if (!best || gain > best.gain) best = { site: s, gain, near };
    }
    // A post that adds almost nothing is a crew stood idle: stop before it.
    if (!best || best.gain < MIN_GAIN) break;
    best.near.forEach((p) => covered.add(p));
    chosen.push({ ...best.site, gain: best.gain, near: best.near });
  }
  const coveredShare = [...covered].reduce((a, p) => a + p.weight, 0);
  return { chosen, coveredShare };
}

/** The share of demand the existing stations already reach, without any event posts. */
export function baselineCover(stations, points, reachM) {
  return points.filter((p) => stations.some((s) => metres(s, p) <= reachM)).reduce((a, p) => a + p.weight, 0);
}

function crewFor(gainShare) {
  if (gainShare >= 0.2) return { als: 1, bls: 1, bikes: 2, label: '1 ALS + 1 BLS + 2 bike teams' };
  if (gainShare >= 0.1) return { als: 1, bls: 0, bikes: 1, label: '1 ALS + 1 bike team' };
  return { als: 0, bls: 1, bikes: 1, label: '1 BLS + 1 bike team' };
}

function nearest(list, p) {
  return list.map((x) => ({ ...x, distanceM: Math.round(metres(x, p)) })).sort((a, b) => a.distanceM - b.distanceM)[0] ?? null;
}

const PHASES = [
  { key: 'buildup', label: 'Build-up' },
  { key: 'peak', label: 'Peak' },
  { key: 'egress', label: 'Egress' },
];

/**
 * @param {{ event, hotspots: Array<{lng,lat,calls,urgent}>, stations: Array<{ref,name,lng,lat}>,
 *           hospitals: Array<{ref,name,lng,lat,edBeds}>, historyWindow: {from,to}, historyCalls: number }} input
 */
export function planEvent({ event, hotspots = [], stations = [], hospitals = [], historyWindow = null, historyCalls = 0 }) {
  const slots = timeline(event);
  const exits = egressLoad(event);
  const patients = patientLoad(event, slots);
  const peakSlot = slots.reduce((b, s) => (s.people > b.people ? s : b), slots[0]);
  const need = resources(event, patients, peakSlot);
  const reachM = event.reachM ?? Math.round(RATES.crowdSpeedMps * 240);
  const nearStations = stations.filter((s) => metres(s, event.focus) <= 2500);

  const phases = PHASES.map(({ key, label }) => {
    const { points, atPeak } = demandPoints(event, slots, exits, hotspots, key);
    const { chosen, coveredShare } = pickPosts(event.sites, points, need.posts, reachM);
    const firstSlot = slots.find((s) => s.phase === key);
    return {
      key, label,
      from: firstSlot?.at ?? null,
      peopleAtPeak: atPeak?.people ?? 0,
      coveredPct: Math.round(coveredShare * 100),
      baselinePct: Math.round(baselineCover(nearStations, points, reachM) * 100),
      posts: chosen.map((s, i) => {
        const hospital = nearest(hospitals, s);
        const station = nearest(nearStations.length ? nearStations : stations, s);
        const by = (kind) => Math.round(100 * s.near.filter((p) => p.kind === kind).reduce((a, p) => a + p.weight, 0));
        return {
          rank: i + 1, ref: s.ref, name: s.name, lng: s.lng, lat: s.lat, access: s.access,
          coversPct: Math.round(s.gain * 100),
          covers: { crowd: by('crowd'), exits: by('exit'), history: by('history') },
          areas: s.near.filter((p) => p.kind !== 'history').map((p) => p.name),
          hotspotsInReach: s.near.filter((p) => p.kind === 'history').length,
          crew: crewFor(s.gain),
          from: station ? { ref: station.ref, name: station.name, lng: station.lng, lat: station.lat, distanceM: station.distanceM } : null,
          hospital: hospital ? {
            ref: hospital.ref, name: hospital.name, lng: hospital.lng, lat: hospital.lat,
            roadKm: +((hospital.distanceM * RATES.roadFactor) / 1000).toFixed(1),
            minutes: Math.round(((hospital.distanceM * RATES.roadFactor) / 1000 / RATES.roadKmh) * 60),
          } : null,
        };
      }),
      demand: points.map(({ kind, ref, name, lng, lat, weight, los }) => ({ kind, ref, name, lng, lat, weight: +weight.toFixed(4), los: los ?? null })),
    };
  });

  // What changes between phases: a post that appears is a move the crews must make.
  const moves = [];
  for (let i = 1; i < phases.length; i++) {
    const before = new Set(phases[i - 1].posts.map((p) => p.ref));
    const after = new Set(phases[i].posts.map((p) => p.ref));
    const added = phases[i].posts.filter((p) => !before.has(p.ref));
    const freed = phases[i - 1].posts.filter((p) => !after.has(p.ref));
    added.forEach((to, j) => moves.push({
      at: phases[i].from, phase: phases[i].key,
      from: freed[j] ? { ref: freed[j].ref, name: freed[j].name, lng: freed[j].lng, lat: freed[j].lat } : null,
      to: { ref: to.ref, name: to.name, lng: to.lng, lat: to.lat },
    }));
  }

  const peak = phases.find((p) => p.key === 'peak');
  const worstZone = [...peakSlot.zones].sort((a, b) => b.density - a.density)[0];
  const worstZoneName = event.zones.find((z) => z.ref === worstZone.ref)?.name;
  const firstF = slots.find((s) => s.zones.some((z) => z.los === 'F'));
  const chokes = exits.filter((x) => x.exceeded).sort((a, b) => b.marginPct - a.marginPct);
  const nearHospital = nearest(hospitals, event.focus);

  const findings = [];
  if (firstF) {
    findings.push({
      key: 'crush', tone: 'bad', at: firstF.at,
      title: `${worstZoneName} reaches Fruin level ${worstZone.los} at peak`,
      detail: `${worstZone.persons.toLocaleString('en')} people on ${event.zones.find((z) => z.ref === worstZone.ref).areaM2.toLocaleString('en')} m² (${worstZone.density} per m²). First area into level F from the time shown.`,
      suggest: 'Stand a post with a bike team inside reach of this area before the crowd closes the access.',
    });
  }
  for (const x of chokes.slice(0, 2)) {
    findings.push({
      key: `choke-${x.ref}`, tone: 'bad', at: phases.find((p) => p.key === 'egress')?.from ?? null,
      title: `${x.name} runs ${x.marginPct}% over capacity on the way out`,
      detail: `${x.inflowPerSec} people/s arriving at a ${x.widthM} m walkway that clears ${x.capacityPersonsPerSec}/s.`,
      suggest: 'Move a post to this exit for the egress phase; ask RTA to meter the platform.',
    });
  }
  findings.push({
    key: 'load', tone: 'warn', at: patients.peakAt,
    title: `About ${patients.presentations} people will need care; ${patients.transports} to hospital`,
    detail: `${RATES.pprPer1000} per 1,000 attendees × ${patients.multiplier} for ${event.risks.map((r) => r.label.toLowerCase()).join(', ')}. Busiest hour ≈ ${patients.peakPerHour} patients.`,
    suggest: `Field ${need.ambulances} ambulances, ${need.bikeTeams} bike teams and ${need.treatmentTents} treatment tent${need.treatmentTents > 1 ? 's' : ''}.`,
  });
  if (historyCalls > 0) {
    findings.push({
      key: 'history', tone: 'info', at: null,
      title: `${historyCalls.toLocaleString('en')} past calls in the event area at these hours`,
      detail: `${hotspots.length} hotspot cells from the call history are weighted into every post.`,
      suggest: 'Posts are biased toward the streets that already generate calls at this time of day.',
    });
  }
  if (peak) {
    findings.push({
      key: 'cover', tone: peak.coveredPct >= 80 ? 'good' : 'warn', at: peak.from,
      title: `The plan reaches ${peak.coveredPct}% of predicted demand within ${Math.round(reachM / RATES.crowdSpeedMps / 60)} min — stations alone reach ${peak.baselinePct}%`,
      detail: `${peak.posts.length} posts at peak, ${reachM} m reach each through the crowd.`,
      suggest: null,
    });
  }
  if (nearHospital) {
    findings.push({
      key: 'hospital', tone: 'info', at: null,
      title: `Nearest emergency department: ${nearHospital.name}, ${((nearHospital.distanceM * RATES.roadFactor) / 1000).toFixed(1)} km by road`,
      detail: `${nearHospital.edBeds ?? '—'} ED beds. Pre-alert it for a mass-gathering surge from ${gstClock(new Date(Date.parse(event.focusAt) - 60 * 60_000).toISOString())} GST.`,
      suggest: 'Send the hospital pre-alert with the expected transport count.',
    });
  }

  return engineResult({
    value: {
      event: { ref: event.ref, name: event.name, focusAt: event.focusAt, opensAt: event.opensAt, endsAt: event.endsAt, attendance: event.attendance },
      reachM, need, patients, exits, slots, phases, moves, findings,
      peak: { at: peakSlot.at, people: peakSlot.people, worstZone: { ...worstZone, name: worstZoneName } },
    },
    unit: 'plan',
    confidence: null,
    window: historyWindow ?? { from: event.opensAt, to: event.endsAt },
    inputs: [
      { source: 'events:permit', rows: 1 },
      { source: 'incidents:history', rows: historyCalls },
      { source: 'stations', rows: stations.length },
      { source: 'hospitals', rows: hospitals.length },
    ],
    factors: [
      { name: 'Predicted crowd density', contribution: 0.55, direction: 'up', detail: 'Fruin level of service per viewing area' },
      { name: 'Exit choke points', contribution: 0.25, direction: 'up', detail: 'Inflow against walkway capacity during egress' },
      { name: 'Historical call hotspots', contribution: 0.2, direction: 'up', detail: 'Past calls at the same hours near the venue' },
    ],
    method: METHOD,
    caveats: [
      'rules over the organiser\'s figures and the call history — not a trained model',
      `patient rate ${RATES.pprPer1000}/1,000 and transport share ${RATES.transportShare * 100}% are mass-gathering planning figures, raised by the event's named risk factors`,
      'walking reach is straight-line; barriers and one-way crowd flow are not modelled',
    ],
    meta: { rulesBased: true },
  });
}
