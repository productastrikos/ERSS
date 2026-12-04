/**
 * Why the edge AI called it a fall — in words an operator (and a booth audience) can read.
 *
 * The device measures how the body moved (contract v0.4 `kinematics`): the torso's angle from
 * the floor before and after, how fast it dropped (body-heights per second), how fast it
 * tipped over (degrees per second) and how long the descent took — and the thresholds its
 * rule used. Each becomes an evidence row that states the value, the threshold and WHY it
 * matters, and the verdict's "ruled out" checks are answered from the same numbers.
 *
 * Pure: no clock, no database — server/test/edgeReasoning.test.js covers it.
 */

/** Used when the device does not send its own thresholds. */
export const DEFAULT_THRESHOLDS = Object.freeze({
  fallDescentHps: 1.2,
  slowDescentHps: 0.3,
  flatAngleDeg: 55,
  standingAngleDeg: 70,
  angularDps: 90,
});

/** A fall is over in about a second; sitting or lying down takes 2–3 s. */
const FAST_DESCENT_MS = 1500;

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const deg = (v) => `${Math.round(v)}°`;
const hps = (v) => (Math.round(v * 10) / 10).toFixed(1);
const fmt = (v) => (Number.isInteger(v) ? String(v) : (Math.round(v * 10) / 10).toFixed(1));

/**
 * The numbers, with the thresholds filled in. The torso angle after the fall falls back to
 * the down person's `torsoAngle` (v0.2 `persons[]`) and the descent time to `posture.descentMs`.
 */
export function measuredOf(body) {
  const k = body?.kinematics ?? {};
  const th = { ...DEFAULT_THRESHOLDS };
  for (const [key, v] of Object.entries(k.thresholds ?? {})) if (isNum(v)) th[key] = v;
  const downPerson = (body?.persons ?? []).find((p) => p.down && isNum(p.torsoAngle)) ?? (body?.persons ?? []).find((p) => isNum(p.torsoAngle));
  const after = isNum(k.torsoAngleAfterDeg) ? k.torsoAngleAfterDeg : isNum(downPerson?.torsoAngle) ? downPerson.torsoAngle : null;
  return {
    before: isNum(k.torsoAngleBeforeDeg) ? k.torsoAngleBeforeDeg : null,
    after: after != null ? Math.abs(after) : null,
    descentHps: isNum(k.peakDescentHps) ? k.peakDescentHps : null,
    angularDps: isNum(k.peakAngularDps) ? k.peakAngularDps : null,
    descentMs: isNum(k.descentMs) ? k.descentMs : isNum(body?.posture?.descentMs) ? body.posture.descentMs : null,
    th,
  };
}

/** True when the device measured anything at all about the movement. */
export const hasKinematics = (m) => m.after != null || m.descentHps != null || m.angularDps != null || m.descentMs != null;

/** Evidence rows: { label, value, why, anomalous } — only for what was measured. */
export function kinematicsRows(body) {
  const m = measuredOf(body);
  const { th } = m;
  const rows = [];

  if (m.after != null) {
    const lying = m.after < th.flatAngleDeg;
    rows.push({
      label: 'Torso angle',
      value: m.before != null ? `${deg(m.before)} → ${deg(m.after)} from the floor` : `${deg(m.after)} from the floor`,
      why: lying
        ? `Upright is ${fmt(th.standingAngleDeg)}–90°; under ${fmt(th.flatAngleDeg)}° the body is horizontal, so the person is lying, not sitting`
        : `Upright is ${fmt(th.standingAngleDeg)}–90°; under ${fmt(th.flatAngleDeg)}° would be lying, so the body is still partly upright`,
      anomalous: lying,
    });
  }

  if (m.descentHps != null) {
    const fall = m.descentHps >= th.fallDescentHps;
    const slow = m.descentHps <= th.slowDescentHps;
    rows.push({
      label: 'Vertical drop',
      value: `${hps(m.descentHps)} body-heights/s`,
      why: fall
        ? `Fall trigger ${fmt(th.fallDescentHps)}; sitting down is about ${fmt(th.slowDescentHps)} over 2–3 s, so this was an uncontrolled drop`
        : slow
          ? `About the speed of sitting down (${fmt(th.slowDescentHps)}); the fall trigger is ${fmt(th.fallDescentHps)}, so this was a controlled movement`
          : `Faster than sitting down (about ${fmt(th.slowDescentHps)}) but under the fall trigger ${fmt(th.fallDescentHps)}`,
      anomalous: fall,
    });
  }

  if (m.angularDps != null) {
    const fast = m.angularDps >= th.angularDps;
    rows.push({
      label: 'Tipping speed',
      value: `${Math.round(m.angularDps)}°/s`,
      why: fast
        ? `Trigger ${fmt(th.angularDps)}°/s; lying down on purpose turns the body far more slowly, so the body toppled`
        : `Under the trigger ${fmt(th.angularDps)}°/s; a slow, controlled turn`,
      anomalous: fast,
    });
  }

  if (m.descentMs != null) {
    const fast = m.descentMs < FAST_DESCENT_MS;
    rows.push({
      label: 'Descent time',
      value: `${(m.descentMs / 1000).toFixed(1)} s from upright to the floor`,
      why: fast
        ? 'A fall is over in about a second; sitting or lying down takes 2–3 s'
        : 'Slower than a typical fall (about 1 s); sitting or lying down takes 2–3 s',
      anomalous: fast,
    });
  }

  return rows;
}

/**
 * The verdict's "ruled out" checks, answered from the measurements. Without kinematics, the
 * answers the rule implies (the device only confirms a person who went down fast and stayed
 * down): what the console has always shown.
 */
export function ruledOutFor(body, threshold) {
  const m = measuredOf(body);
  const still = { label: `No movement ${threshold} s`, answer: true };
  const up = { label: 'Got up again', answer: false };
  if (!hasKinematics(m)) {
    return [
      { label: 'Sat or knelt down', answer: false },
      up,
      { label: 'Sudden descent', answer: true },
      still,
    ];
  }
  const { th } = m;
  // Sitting or kneeling: the torso stays upright-ish, or the body came down at sitting speed.
  const sat = m.after != null ? m.after >= th.flatAngleDeg
    : m.descentHps != null ? m.descentHps < th.fallDescentHps
      : m.descentMs != null ? m.descentMs >= FAST_DESCENT_MS : false;
  const sudden = m.descentHps != null ? m.descentHps >= th.fallDescentHps
    : m.angularDps != null ? m.angularDps >= th.angularDps
      : m.descentMs != null ? m.descentMs < FAST_DESCENT_MS : true;
  const satWhy = m.after != null ? ` (torso ${deg(m.after)})` : '';
  const suddenWhy = m.descentHps != null ? ` (${hps(m.descentHps)} body-heights/s)`
    : m.angularDps != null ? ` (${Math.round(m.angularDps)}°/s)`
      : m.descentMs != null ? ` (${(m.descentMs / 1000).toFixed(1)} s)` : '';
  return [
    { label: `Sat or knelt down${satWhy}`, answer: sat },
    up,
    { label: `Sudden descent${suddenWhy}`, answer: sudden },
    still,
  ];
}

/** Demo mode: the fall was played on a screen in front of the camera. Null when off. */
export function demoOf(body) {
  const d = body?.demo;
  if (!d?.on) return null;
  return {
    source: d.source === 'screen_detected' ? 'screen_detected' : 'manual',
    confidence: isNum(d.confidence) ? Math.max(0, Math.min(1, d.confidence)) : null,
    note: d.note ?? null,
  };
}

export function demoRow(demo) {
  if (!demo) return null;
  return {
    label: 'Demo mode',
    value: 'Fall played on a screen in front of the camera',
    why: demo.source === 'screen_detected'
      ? `The device recognised a screen in view${demo.confidence != null ? ` (${Math.round(demo.confidence * 100)}%)` : ''}; the full response still runs so the room can see it${demo.note ? ` · ${demo.note}` : ''}`
      : `Switched on by the operator on the device; the full response still runs so the room can see it${demo.note ? ` · ${demo.note}` : ''}`,
    anomalous: false,
  };
}

export function privacyRow(body) {
  if (!body?.privacy?.faceBlur) return null;
  return {
    label: 'Privacy',
    value: 'Faces blurred on the device',
    why: 'Faces are blurred before any picture or clip leaves the camera',
    anomalous: false,
  };
}
