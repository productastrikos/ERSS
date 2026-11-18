/**
 * The Apple Watch demo, without the phones — the console's "Run demo" menu.
 *
 * Plays what the citizen app does when its wearable sees a heart-rate spike: the demo
 * citizen's watch has read a resting heart for two minutes, then a climb to ~168 bpm with
 * the oxygen sagging; the app raises an SOS carrying those readings (services/sos.js, the
 * same path a real phone takes), and keeps streaming the watch while help is on the way.
 * From there nothing is scripted: the AI dispatches, the crew drives, the hospital is
 * pre-alerted from the vitals — exactly as for an SOS from the phone.
 *
 * The readings are synthesised and the device is labelled "(simulated)" everywhere it shows.
 */

import { one } from '../lib/db.js';
import { bus } from '../lib/bus.js';
import { logger } from '../lib/logger.js';
import { AppError } from '../lib/errors.js';
import * as sos from '../services/sos.js';
import { actorFrom } from '../services/actor.js';

const CITIZEN_REF = 'CIT-71BE';
const DEVICE = 'Apple Watch (simulated)';
const STEP_MS = 5_000;
const STREAM_FOR_MS = 8 * 60_000;
/** Somewhere sensible if the trial fleet cannot be placed (Mirdif, Algeria St). */
const FALLBACK = { lng: 55.4205, lat: 25.2215 };

let stream = null;
bus.on('sim:reset', () => stopStream());

function stopStream() {
  if (stream) clearInterval(stream.timer);
  stream = null;
}

const jitter = (n) => (Math.random() - 0.5) * n;

/** Two minutes resting, then a minute's climb into a sustained spike. */
function leadUp(nowMs) {
  const out = [];
  const from = nowMs - 3 * 60_000;
  for (let t = from, i = 0; t <= nowMs; t += STEP_MS, i++) {
    const climb = Math.max(0, (t - (nowMs - 60_000)) / 60_000);          // 0 → 1 over the last minute
    out.push({ ts: Math.round(t), bpm: Math.round(74 + 94 * climb ** 1.4 + jitter(4)), spo2: Math.round(98 - 4 * climb + jitter(0.8)) });
  }
  return out;
}

export async function startWatchSos() {
  if (stream) throw new AppError('conflict', 409, 'The watch demo is already running');
  const user = await one(
    `SELECT u.id, u.ref, u.name, u.role, u.agency_id, u.zone_scope, u.unit_id, a.code AS agency_code
       FROM users u LEFT JOIN agencies a ON a.id = u.agency_id
      WHERE u.ref = $1 AND u.archived_at IS NULL`, [CITIZEN_REF]);
  if (!user) throw new AppError('not_found', 404, `The demo citizen ${CITIZEN_REF} is missing`);
  const actor = actorFrom(user);

  const place = (await sos.demoPlace().catch(() => null)) ?? FALLBACK;
  const now = Date.now();
  const readings = leadUp(now);
  const peak = readings.at(-1);
  const out = await sos.create({
    kind: 'cardiac',
    lng: place.lng, lat: place.lat,
    note: `Apple Watch: heart rate ${peak.bpm} bpm sustained, SpO₂ ${peak.spo2}% — automatic SOS from ${user.name}'s watch.`,
    vitals: readings, vitalsDevice: DEVICE,
  }, actor);

  // The watch keeps reporting while help is on the way.
  let bpm = peak.bpm; let spo2 = peak.spo2;
  const startedAt = Date.now();
  stream = {
    ref: out.ref,
    timer: setInterval(async () => {
      try {
        const row = await one('SELECT state FROM incidents WHERE ref = $1', [out.ref]);
        if (!row || ['closed', 'cancelled', 'resolved_on_scene', 'non_emergency'].includes(row.state) || Date.now() - startedAt > STREAM_FOR_MS) { stopStream(); return; }
        // On scene the crew settles the patient: the rate eases back toward ~110.
        const target = ['on_scene', 'transporting', 'at_hospital'].includes(row.state) ? 112 : 166;
        bpm += (target - bpm) * 0.15 + jitter(4);
        spo2 += ((target < 150 ? 97 : 93) - spo2) * 0.2 + jitter(0.6);
        await sos.addVitals(out.ref, [{ ts: Date.now(), bpm: Math.round(bpm), spo2: Math.round(Math.min(100, spo2)) }], DEVICE, actor);
      } catch (err) {
        logger.warn({ err: err.message }, '[watch-demo] reading not stored');
      }
    }, STEP_MS),
  };
  stream.timer.unref?.();
  logger.info({ ref: out.ref, bpm: peak.bpm }, '[watch-demo] SOS raised from the simulated watch');
  return { ref: out.ref, bpm: peak.bpm, spo2: peak.spo2, citizen: user.name, device: DEVICE };
}

export const watchDemoRunning = () => stream?.ref ?? null;

