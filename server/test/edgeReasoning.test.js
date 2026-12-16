/**
 * The edge AI's reasoning rows and its "ruled out" answers (services/edgeReasoning.js):
 * value, threshold and why, computed from the device's v0.4 `kinematics`.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { kinematicsRows, ruledOutFor, demoOf, demoRow, privacyRow } from '../services/edgeReasoning.js';

const fall = {
  kinematics: {
    torsoAngleBeforeDeg: 84, torsoAngleAfterDeg: 18, peakDescentHps: 1.4, peakAngularDps: 210, descentMs: 700,
    thresholds: { fallDescentHps: 1.2, slowDescentHps: 0.3, flatAngleDeg: 55, standingAngleDeg: 70, angularDps: 90 },
  },
};

test('a real fall: every row states value, threshold and why', () => {
  const rows = kinematicsRows(fall);
  const by = Object.fromEntries(rows.map((r) => [r.label, r]));
  assert.equal(by['Torso angle'].value, '84° → 18° from the floor');
  assert.match(by['Torso angle'].why, /under 55° the body is horizontal, so the person is lying, not sitting/);
  assert.equal(by['Vertical drop'].value, '1.4 body-heights/s');
  assert.match(by['Vertical drop'].why, /Fall trigger 1\.2; sitting down is about 0\.3 over 2–3 s, so this was an uncontrolled drop/);
  assert.equal(by['Tipping speed'].anomalous, true);
  assert.equal(by['Descent time'].value, '0.7 s from upright to the floor');
  assert.ok(rows.every((r) => r.anomalous));
});

test('ruled out: computed from the kinematics', () => {
  const r = ruledOutFor(fall, 10);
  assert.deepEqual(r.map((x) => x.answer), [false, false, true, true]);
  assert.equal(r[0].label, 'Sat or knelt down (torso 18°)');
  assert.equal(r[2].label, 'Sudden descent (1.4 body-heights/s)');
});

test('sitting down: answered the other way', () => {
  const sit = { kinematics: { torsoAngleAfterDeg: 72, peakDescentHps: 0.3, descentMs: 2600 } };
  const r = ruledOutFor(sit, 10);
  assert.equal(r[0].answer, true);
  assert.equal(r[2].answer, false);
  const rows = kinematicsRows(sit);
  assert.match(rows.find((x) => x.label === 'Vertical drop').why, /controlled movement/);
});

test('no kinematics: the answers the console has always shown, no rows', () => {
  assert.deepEqual(kinematicsRows({}), []);
  assert.deepEqual(ruledOutFor({}, 10).map((x) => [x.label, x.answer]), [
    ['Sat or knelt down', false], ['Got up again', false], ['Sudden descent', true], ['No movement 10 s', true],
  ]);
});

test('torso angle falls back to the down person; descent to posture', () => {
  const rows = kinematicsRows({ persons: [{ down: true, torsoAngle: 12 }], posture: { descentMs: 900 } });
  assert.deepEqual(rows.map((r) => r.label), ['Torso angle', 'Descent time']);
});

test('demo and privacy rows', () => {
  assert.equal(demoOf({ demo: { on: false } }), null);
  const d = demoOf({ demo: { on: true, source: 'screen_detected', confidence: 0.87 } });
  assert.match(demoRow(d).why, /recognised a screen in view \(87%\)/);
  assert.equal(privacyRow({ privacy: { faceBlur: true } }).value, 'Faces blurred on the device');
  assert.equal(privacyRow({}), null);
});
