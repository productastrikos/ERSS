/**
 * The AI call-taker's engines — which call is the same incident, what priority a call is
 * given, and which alerts an incident is about to cause. All pure, so these are golden fixtures.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { linkReports, RULES } from '../engines/secondReport.js';
import { collectFacts, factRows, triageCall, moreUrgent } from '../engines/callTriage.js';
import { foresee } from '../engines/foresight.js';
import { COLLISION_WITNESS, COLLAPSE_BYSTANDER, CALL_SCRIPTS } from '../sim/scripts/callScripts.js';

const T0 = Date.parse('2026-11-16T10:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();
const WINDOW = { from: iso(T0), to: iso(T0 + 60_000) };

/** Roughly this many metres east of the incident, at Dubai's latitude. */
const LNG = 55.40563; const LAT = 25.12809;
const east = (m) => LNG + m / (111_320 * Math.cos((LAT * Math.PI) / 180));

const incident = { ref: 'INC-1', kind: 'rta', lng: LNG, lat: LAT, reportedAt: iso(T0), source: 'sensor' };
const call = (m, afterSec, what = null) => ({ lng: east(m), lat: LAT, receivedAt: iso(T0 + afterSec * 1000), what });

describe('secondReport — is it the same incident?', () => {
  test('a handset close by, soon after, is the same incident', () => {
    const { value } = linkReports({ incident, call: call(38, 22, 'collision') });
    assert.equal(value.linked, true);
    assert.ok(value.distanceM >= 36 && value.distanceM <= 40, `distance was ${value.distanceM}`);
    assert.equal(value.apartSec, 22);
    assert.ok(value.factors.every((f) => f.ok));
  });

  test('a handset further than the radius is a different incident', () => {
    const { value } = linkReports({ incident, call: call(RULES.radiusM + 100, 22) });
    assert.equal(value.linked, false);
    assert.equal(value.factors.find((f) => f.label === 'Distance').ok, false);
  });

  test('a call long after the window is a different incident', () => {
    const { value } = linkReports({ incident, call: call(30, RULES.windowSec + 60) });
    assert.equal(value.linked, false);
    assert.equal(value.factors.find((f) => f.label === 'Time apart').ok, false);
  });

  test('a caller describing a different kind of emergency is not linked', () => {
    const { value } = linkReports({ incident, call: call(30, 20, 'collapse') });
    assert.equal(value.linked, false);
  });

  test('it never invents a confidence — a lookup has none', () => {
    const r = linkReports({ incident, call: call(30, 20) });
    assert.equal(r.confidence, null);
    assert.equal(r.meta.rulesBased, true);
  });
});

describe('callTriage — the priority the AI gives a call', () => {
  const triage = (script) => triageCall(collectFacts(script.turns.map((t) => ({ gives: t.gives }))), WINDOW).value;

  test('a collapse that is not breathing is P1 cardiac arrest, and says why', () => {
    const t = triage(COLLAPSE_BYSTANDER);
    assert.equal(t.priority, 'P1');
    assert.equal(t.kind, 'cardiac_arrest');
    assert.ok(t.rules.some((r) => /not breathing/i.test(r.label)));
    assert.ok(t.rules.some((r) => /no response/i.test(r.label)));
  });

  test('a collision with a trapped driver is P1', () => {
    const t = triage(COLLISION_WITNESS);
    assert.equal(t.priority, 'P1');
    assert.equal(t.kind, 'rta');
  });

  test('the priority follows the caller\'s answers, not the script: awake and breathing is lower', () => {
    const awake = triageCall(collectFacts([{ gives: { what: 'collapse', patients: 1 } }, { gives: { heavyBleeding: false } }]), WINDOW).value;
    assert.notEqual(awake.priority, 'P1');
    assert.equal(awake.kind, 'medical_general');
  });

  test('not responding but breathing is P1, and not called a cardiac arrest', () => {
    const t = triageCall(collectFacts([{ gives: { what: 'collapse', patients: 1, unresponsive: true, breathing: true } }]), WINDOW).value;
    assert.equal(t.priority, 'P1');
    assert.equal(t.kind, 'medical_general');
    assert.match(t.complaint, /but breathing/);
    const unknown = triageCall(collectFacts([{ gives: { what: 'collapse', patients: 1, unresponsive: true } }]), WINDOW).value;
    assert.equal(unknown.kind, 'cardiac_arrest');
  });

  test('a pedestrian struck, conscious and not bleeding heavily, is P2', () => {
    const t = triageCall(collectFacts([{ gives: { what: 'pedestrian', injured: 1, heavyBleeding: false } }]), WINDOW).value;
    assert.equal(t.priority, 'P2');
  });

  test('three or more patients raises the priority one level', () => {
    const t = triageCall(collectFacts([{ gives: { what: 'pedestrian', injured: 1, patients: 3 } }]), WINDOW).value;
    assert.equal(t.priority, 'P1');
  });

  test('every rule that fired is listed, and no confidence is invented', () => {
    const r = triageCall(collectFacts(COLLAPSE_BYSTANDER.turns.map((t) => ({ gives: t.gives }))), WINDOW);
    assert.ok(r.value.rules.length >= 2);
    assert.equal(r.confidence, null);
    assert.equal(r.meta.rulesBased, true);
  });

  test('moreUrgent orders the priorities', () => {
    assert.equal(moreUrgent('P1', 'P2'), true);
    assert.equal(moreUrgent('P2', 'P1'), false);
    assert.equal(moreUrgent('P1', 'P1'), false);
  });

  test('facts read back as rows, nothing unsaid is assumed', () => {
    const rows = factRows(collectFacts([{ gives: { what: 'collision', vehicles: 2 } }]));
    assert.deepEqual(rows.map((r) => r.label), ['Vehicles']);
  });
});

describe('foresight — the alerts an incident is about to cause', () => {
  const NOW = T0 + 30_000;
  const base = {
    nowMs: NOW,
    incident: { ref: 'INC-1', kind: 'rta', priority: 'P1', source: 'sensor', reportedAt: iso(T0), patients: 2, accessNote: null, complaint: 'Two-car collision' },
    targetSec: 480,
    dispatch: { state: 'assigned', dueAtMs: null, unitRef: 'AMB-16', callsign: 'Medic 16', arrivesAtMs: NOW + 240_000 },
    sector: null, hospital: null,
    signals: { queueGrowthPerMin: 11, camera: 'RTA-CAM-211' },
    calls: { count: 0, facts: null },
  };
  const keys = (r) => r.value.items.map((i) => i.key);

  test('a growing queue predicts a second collision and more callers', () => {
    const r = foresee(base);
    assert.ok(keys(r).includes('queue-secondary'));
    assert.ok(keys(r).includes('more-calls'));
  });

  test('an arrival comfortably inside the target is said to be on track, not an alert', () => {
    const item = foresee(base).value.items.find((i) => i.key === 'response-target');
    assert.equal(item.likelihood, 'on_track');
  });

  test('an arrival past the target is a likely breach', () => {
    const late = { ...base, dispatch: { ...base.dispatch, arrivesAtMs: T0 + 600_000 } };
    const item = foresee(late).value.items.find((i) => i.key === 'response-target');
    assert.equal(item.likelihood, 'likely');
    assert.match(item.title, /missed by/);
  });

  test('the last ambulance in a sector predicts a coverage gap', () => {
    const r = foresee({ ...base, sector: { ref: 'S1', name: 'Dubai Silicon Oasis', availableAfter: 0, raised: false } });
    assert.ok(keys(r).includes('coverage-drop'));
    const none = foresee({ ...base, sector: { ref: 'S1', name: 'Dubai Silicon Oasis', availableAfter: 2, raised: false } });
    assert.ok(!keys(none).includes('coverage-drop'));
  });

  test('what a caller reports changes the forecast: a trapped driver brings Civil Defence', () => {
    const before = foresee(base).value.items.find((i) => i.key === 'agencies');
    assert.ok(!/Civil Defence/.test(before.title));
    const after = foresee({ ...base, calls: { count: 1, facts: { trapped: 1, fuel: true, fire: false, notBreathing: false, heavyBleeding: false } } }).value.items.find((i) => i.key === 'agencies');
    assert.match(after.title, /Civil Defence/);
    assert.notEqual(after.sig, before.sig, 'the signature must change so the room is told again');
  });

  test('calls already received are counted off the expected callers', () => {
    const one = foresee({ ...base, calls: { count: 1, facts: null } }).value.items.find((i) => i.key === 'more-calls');
    const none = foresee(base).value.items.find((i) => i.key === 'more-calls');
    assert.ok(one.title !== none.title);
  });

  test('a P1 always forecasts the hospital pre-alert', () => {
    assert.ok(keys(foresee(base)).includes('prealert'));
    assert.ok(!keys(foresee({ ...base, incident: { ...base.incident, priority: 'P3' } })).includes('prealert'));
  });

  test('it says it is rules over live state and never a confidence', () => {
    const r = foresee(base);
    assert.equal(r.confidence, null);
    assert.equal(r.meta.rulesBased, true);
    assert.ok(r.caveats.some((c) => /not a trained model/.test(c)));
  });
});

describe('call scripts', () => {
  test('every script is a caller\'s side only — it carries no priority or dispatch decision', () => {
    for (const s of Object.values(CALL_SCRIPTS)) {
      const text = JSON.stringify(s);
      assert.ok(!/"priority"/.test(text), `${s.id} must not carry a priority`);
      assert.ok(!/"unit/.test(text), `${s.id} must not name an ambulance`);
    }
  });

  test('an intake script has a handset location; a witness script is placed by its incident', () => {
    assert.ok(COLLAPSE_BYSTANDER.location);
    assert.ok(COLLISION_WITNESS.caller.offsetM > 0);
  });
});
