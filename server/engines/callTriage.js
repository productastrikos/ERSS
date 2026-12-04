/**
 * callTriage — the priority the AI call-taker gives a call, from what the caller said.
 *
 * PURE. A call-taker's job is a short set of questions whose answers decide how fast the
 * ambulance goes: is the patient awake, breathing, trapped, bleeding; is there fire. This
 * reads those answers and returns the incident's kind, its priority and the patient count —
 * with every rule that fired, so "why P1?" is answered by the caller's own words on screen.
 *
 * It is deliberately modest, like engines/triage.js: a rules-based starting point, never a
 * clinical determinant — the product does not pretend to be AMPDS. It says so
 * (`meta.rulesBased`) and carries no confidence number (docs/08 §1).
 *
 * Only what the caller's words carry (`gives` on each turn) counts. A question the caller
 * has not answered is not assumed either way.
 */

import { engineResult } from '../lib/result.js';

export const METHOD = 'call-triage-rules-v1';

/** What each scripted turn can tell us. Everything is optional; absent means "not said". */
export function collectFacts(turns) {
  const f = {
    what: null, vehicles: null, patients: null,
    trapped: 0, injured: 0, fuel: false, fire: false,
    unresponsive: false, notBreathing: false, heavyBleeding: false, bleedingDenied: false,
    // From a live caller (services/callAgent.js extractFacts): what they confirmed is fine,
    // and what a fall adds.
    awake: false, breathing: false, headInjury: false, ageYears: null, elderly: false, notes: [],
  };
  for (const t of turns) {
    const g = t.gives ?? {};
    if (g.what) f.what = g.what;
    if (typeof g.vehicles === 'number') f.vehicles = g.vehicles;
    if (typeof g.patients === 'number') f.patients = g.patients;
    if (typeof g.trapped === 'number') f.trapped = Math.max(f.trapped, g.trapped);
    if (typeof g.injured === 'number') f.injured += g.injured;
    if (g.fuel) f.fuel = true;
    if (g.fire) f.fire = true;
    if (g.unresponsive) f.unresponsive = true;
    if (g.notBreathing) f.notBreathing = true;
    if (g.heavyBleeding) f.heavyBleeding = true;
    if (g.heavyBleeding === false) f.bleedingDenied = true;
    if (g.awake && !f.unresponsive) f.awake = true;
    if (g.breathing && !f.notBreathing) f.breathing = true;
    if (g.headInjury) f.headInjury = true;
    if (typeof g.ageYears === 'number') f.ageYears = g.ageYears;
    if (g.elderly) f.elderly = true;
    if (g.note) f.notes.push(String(g.note).slice(0, 120));
  }
  return f;
}

/** Facts as the rows the console prints under the call. */
export function factRows(f) {
  const rows = [];
  if (f.vehicles != null) rows.push({ label: 'Vehicles', value: String(f.vehicles) });
  if (f.trapped) rows.push({ label: 'Trapped', value: `${f.trapped} person${f.trapped === 1 ? '' : 's'} — conscious, cannot get out`, tone: 'bad' });
  if (f.unresponsive) rows.push({ label: 'Responding', value: 'no response when spoken to', tone: 'bad' });
  if (f.notBreathing) rows.push({ label: 'Breathing', value: 'not breathing normally', tone: 'bad' });
  if (f.injured) rows.push({ label: 'Hurt, out of the vehicle', value: `${f.injured}`, tone: 'warn' });
  if (f.fuel) rows.push({ label: 'Hazard', value: 'smell of petrol — fuel on the road', tone: 'bad' });
  if (f.fire) rows.push({ label: 'Hazard', value: 'fire or smoke', tone: 'bad' });
  if (f.heavyBleeding) rows.push({ label: 'Bleeding', value: 'heavy bleeding', tone: 'bad' });
  else if (f.bleedingDenied) rows.push({ label: 'Bleeding', value: 'none heavy', tone: 'good' });
  if (f.what === 'fall') rows.push({ label: 'What happened', value: 'a fall', tone: 'warn' });
  if (f.awake && !f.unresponsive) rows.push({ label: 'Responding', value: 'awake and answering', tone: 'good' });
  if (f.breathing && !f.notBreathing) rows.push({ label: 'Breathing', value: 'breathing', tone: 'good' });
  if (f.headInjury) rows.push({ label: 'Head', value: 'hit their head', tone: 'bad' });
  if (f.ageYears != null) rows.push({ label: 'Age', value: `about ${f.ageYears}`, tone: f.ageYears >= 65 ? 'warn' : undefined });
  else if (f.elderly) rows.push({ label: 'Age', value: 'elderly', tone: 'warn' });
  for (const n of f.notes ?? []) rows.push({ label: 'Note', value: n });
  return rows;
}

const ORDER = ['P1', 'P2', 'P3', 'P4'];
const raised = (p) => ORDER[Math.max(0, ORDER.indexOf(p) - 1)];

/** What the caller described, as an incident kind. */
function kindOf(f) {
  // Not breathing, or not responding with breathing not yet confirmed: arrest until proven
  // otherwise. Not responding but breathing is NOT an arrest: still P1, worded as it is.
  if (f.what === 'collapse') return f.notBreathing || (f.unresponsive && !f.breathing) ? 'cardiac_arrest' : 'medical_general';
  if (f.what === 'collision' || f.what === 'pedestrian') return 'rta';
  if (f.what === 'fire') return 'fire_related';
  if (f.what === 'fall') return 'trauma_fall';
  return 'medical_general';
}

const KIND_WORDS = {
  cardiac_arrest: 'Collapsed — not responding and not breathing normally',
  medical_general: 'Medical emergency reported by a caller',
  rta: 'Road collision reported by a caller',
  fire_related: 'Fire reported by a caller',
  trauma_fall: 'Fall reported by a caller',
};

/**
 * @param {ReturnType<typeof collectFacts>} f
 * @param {{ from: string, to: string }} window
 */
export function triageCall(f, window) {
  const rules = [];
  let priority = 'P3';

  // Immediate threats to life: P1, whatever else was said.
  if (f.notBreathing) rules.push({ label: 'Not breathing normally', detail: 'immediate life threat — cardiac arrest until proven otherwise', sets: 'P1' });
  if (f.unresponsive) rules.push({ label: 'No response when spoken to', detail: 'unresponsive adult — life threat', sets: 'P1' });
  if (f.heavyBleeding) rules.push({ label: 'Heavy bleeding', detail: 'bleeding that will not stop — life threat', sets: 'P1' });
  if (f.trapped) rules.push({ label: 'Person trapped', detail: 'entrapment — extrication needed, time-critical', sets: 'P1' });
  if (f.fire) rules.push({ label: 'Fire or smoke', detail: 'fire with people at the scene', sets: 'P1' });
  if (rules.some((r) => r.sets === 'P1')) priority = 'P1';

  // Hurt but awake and breathing: P2.
  // A fall that hit the head, or an elderly faller: P2 (bleed on the brain, hip fracture).
  if (priority !== 'P1' && f.what === 'fall' && (f.headInjury || f.elderly || (f.ageYears ?? 0) >= 65)) {
    rules.push({ label: f.headInjury ? 'Fall with a head injury' : 'Fall in an older person', detail: f.headInjury ? 'risk of a bleed on the brain or a neck injury' : 'high risk of fracture and of a long lie', sets: 'P2' });
    priority = 'P2';
  }
  if (priority !== 'P1' && (f.injured > 0 || f.what === 'collision' || f.what === 'pedestrian')) {
    rules.push({ label: 'Injury with a significant mechanism', detail: f.what === 'pedestrian' ? 'pedestrian struck by a vehicle' : 'road collision with injured people', sets: 'P2' });
    priority = 'P2';
  }
  if (!rules.length) rules.push({ label: 'No life threat reported', detail: 'awake, breathing, no major bleeding', sets: 'P3' });

  // Several patients: one level more urgent (a second ambulance is likely needed).
  const patients = Math.max(1, f.patients ?? (f.vehicles ? f.vehicles : 1));
  let multi = false;
  if (patients >= 3 && priority !== 'P1') { priority = raised(priority); multi = true; rules.push({ label: `${patients} patients`, detail: 'more than two casualties — raised one level', sets: priority }); }

  const kind = kindOf(f);
  const why = rules.filter((r) => r.sets === priority || multi).map((r) => r.label.toLowerCase()).slice(0, 3).join(', ');
  const complaint = [
    kind === 'medical_general' && f.what === 'collapse' && f.unresponsive ? 'Collapsed — not responding, but breathing' : KIND_WORDS[kind],
    f.trapped ? `${f.trapped} trapped` : null,
    f.fuel ? 'smell of petrol' : null,
    f.heavyBleeding ? 'heavy bleeding' : null,
  ].filter(Boolean).join(' · ');

  return engineResult({
    value: { priority, kind, patients, complaint, why, rules, facts: f },
    unit: 'priority',
    confidence: null,
    window,
    inputs: [{ source: 'caller answers (this call)', rows: Object.values(f).filter((v) => v && v !== 0).length }],
    factors: rules.map((r) => ({ name: r.label, contribution: 1 / rules.length, direction: 'up', detail: `${r.detail} → ${r.sets}` })),
    method: METHOD,
    caveats: ['Rules-based starting point; not a clinical determinant', 'Caller answers are scripted in this build'],
    meta: { rulesBased: true },
  });
}

/** True when `a` is more urgent than `b`. */
export const moreUrgent = (a, b) => ORDER.indexOf(a) < ORDER.indexOf(b);
