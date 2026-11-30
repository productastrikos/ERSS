/**
 * The partner vehicles — Civil Defence and Police arriving at the scene.
 *
 * Whoever holds the app answers the alert. This does the rest of what the trial cannot have:
 * a real fire engine reporting its position. When a partner turns out, its vehicle drives its
 * road route from its post through the same drive model an ambulance uses (engines/drive.js),
 * and the console's map and the app see it arrive.
 *
 * With no app open, or an app that has not answered within a minute, a simulated party answers
 * too — so a demonstration is never stalled by a phone left on a table. Every step taken that
 * way is written as simulated, and the screens say so.
 *
 * Partner vehicles are NOT in the `units` table's live state: the console's fleet numbers are
 * the eight trial ambulances, and a fire engine must not change them. They live here, in
 * memory, and leave the map when they stand down.
 */

import { bus } from '../lib/bus.js';
import { logger } from '../lib/logger.js';
import { nowIso } from '../lib/clock.js';
import { partnerAppOnline } from '../realtime/index.js';
import * as fanout from '../realtime/fanout.js';
import * as partners from '../services/partners.js';
import * as decisions from '../services/decisions.js';
import * as driveModel from '../engines/drive.js';
import { _internal as geo } from './live.js';

const rand = (a, b) => a + Math.random() * (b - a);

/** How long a real person holding the app gets before the simulated party answers for them. */
const HUMAN_WINDOW_MS = 60_000;

/** alertRef → { due times, the planned road, how far along it is } */
const vehicles = new Map();

const simActor = (party) => Object.freeze({
  id: null, ref: party === 'POLICE' ? 'POLICE-SIM' : 'CD-SIM', name: 'Simulated partner', role: 'system', kind: 'system',
  agencyCode: party, agencyId: null, unitId: null, zoneScope: [],
});

function initial(alert) {
  const now = Date.now();
  return {
    alertRef: alert.ref,
    ackAt: now + rand(6, 11) * 1000,
    turnoutAt: 0,
    controlAt: 0,
    releaseAt: 0,
    humanUntil: now + HUMAN_WINDOW_MS,
    route: null,
    routing: false,
    elapsed: 0,
    travelled: 0,
    position: alert.payload?.start ?? null,
    heading: null,
    speedKmh: null,
  };
}

/** A person is answering this alert, unless they have left it unanswered too long. */
function personHasIt(alert, v) {
  return partnerAppOnline(alert.party) && Date.now() < v.humanUntil;
}

async function planRoad(alert, v) {
  v.routing = true;
  const to = alert.position;
  const from = v.position ?? to;
  try {
    const road = await decisions.bestRoad(from, to, { mode: 'emergency' }).catch(() => null);
    const raw = road?.best.raw ?? { coords: geo.straightLine(from, to), steps: [], speeds: [] };
    const coords = raw.coords;
    const cum = [0];
    for (let i = 1; i < coords.length; i++) cum.push(cum[i - 1] + geo.haversine(coords[i - 1], coords[i]));
    const drive = driveModel.analyse({ coords, steps: raw.steps ?? [], speeds: raw.speeds ?? [] }, { mode: 'emergency' });
    v.route = { coords, cum, total: cum[cum.length - 1], drive };
    v.elapsed = 0;
    v.travelled = 0;
    const etaSec = drive ? Math.round(drive.tcum[drive.tcum.length - 1]) : Math.round(v.route.total / 14);
    await partners.noteDrive(alert.ref, { etaSec, distanceM: Math.round(v.route.total) });
  } catch (err) {
    logger.warn({ err: err.message, alert: alert.ref }, '[partners] route failed');
  } finally {
    v.routing = false;
  }
}

function driveOn(v, dt) {
  const r = v.route;
  if (!r) return false;
  v.elapsed += dt;
  const before = v.travelled;
  if (r.drive) {
    const done = v.elapsed >= r.drive.tcum[r.drive.tcum.length - 1];
    v.travelled = done ? r.total : Math.min(r.total, driveModel.distanceAt(r.drive, v.elapsed));
    v.speedKmh = v.travelled >= r.total ? 0 : Math.round(driveModel.speedAt(r.drive, v.travelled) * 3.6);
  } else {
    v.travelled = Math.min(r.total, v.travelled + 14 * dt);
    v.speedKmh = 50;
  }
  const { at, heading } = geo.pointAlong(r, v.travelled);
  v.position = at;
  if (v.travelled > before) v.heading = heading;
  return v.travelled >= r.total;
}

const remainingPath = (v) => {
  const r = v.route;
  if (!r) return null;
  const { at } = geo.pointAlong(r, v.travelled);
  let i = 1;
  while (i < r.cum.length - 1 && r.cum[i] < v.travelled) i++;
  return [at, ...r.coords.slice(i)];
};

const etaOf = (v) => {
  const r = v.route;
  if (!r) return null;
  if (r.drive) return Math.round(driveModel.remainingSec(r.drive, v.travelled));
  return Math.round((r.total - v.travelled) / 14);
};

async function stepOne(alert, dt) {
  let v = vehicles.get(alert.ref);
  if (!v) { v = initial(alert); vehicles.set(alert.ref, v); }
  const now = Date.now();
  const actor = simActor(alert.party);
  const go = (step) => partners.advanceAgency(alert.ref, step, actor, { simulated: true });

  switch (alert.state) {
    case 'alerted':
      if (!personHasIt(alert, v) && now >= v.ackAt) {
        await go('acknowledge');
        v.turnoutAt = now + rand(6, 10) * 1000;
        v.humanUntil = now + HUMAN_WINDOW_MS;
      }
      return;
    case 'acknowledged':
      if (!v.turnoutAt) v.turnoutAt = now + rand(6, 10) * 1000;
      if (!personHasIt(alert, v) && now >= v.turnoutAt) await go('enroute');
      return;
    case 'enroute': {
      if (!v.route && !v.routing) { await planRoad(alert, v); return; }
      if (driveOn(v, dt)) {
        await partners.advanceAgency(alert.ref, 'onscene', actor, { simulated: alert.simulated });
        v.controlAt = Date.now() + rand(110, 170) * 1000;
        v.humanUntil = Date.now() + HUMAN_WINDOW_MS * 3;
      }
      return;
    }
    case 'onscene':
      if (!v.controlAt) v.controlAt = now + rand(110, 170) * 1000;
      if (!personHasIt(alert, v) && now >= v.controlAt) {
        await go('controlled');
        v.releaseAt = now + rand(40, 70) * 1000;
      }
      return;
    case 'controlled':
      if (!v.releaseAt) v.releaseAt = now + rand(40, 70) * 1000;
      if (!personHasIt(alert, v) && now >= v.releaseAt) await go('standdown');
      break;
    default:
  }
}

/** Roughly 45 m either side of the incident, by agency, so the marks can be told apart. */
const parkedAt = (a) => [a.position[0], a.position[1] + (a.party === 'POLICE' ? -0.0004 : 0.0004)];

/** What the map draws: one record per partner vehicle on the road or at the scene. */
export function frame({ withPaths = false } = {}) {
  const out = [];
  for (const [, v] of vehicles) {
    if (!v.alert || !v.position) continue;
    const a = v.alert;
    if (!a.unit || !['enroute', 'onscene', 'controlled'].includes(a.state)) continue;
    out.push({
      alertRef: a.ref,
      incidentRef: a.incidentRef,
      party: a.party,
      unitRef: a.unit.ref,
      callsign: a.unit.callsign,
      unitKind: a.unit.kind,
      state: a.state,
      position: a.state === 'enroute' ? v.position : parkedAt(a),
      heading: v.heading,
      speedKmh: a.state === 'enroute' ? v.speedKmh : 0,
      etaSec: a.state === 'enroute' ? etaOf(v) : null,
      simulated: true,
      ...(withPaths && a.state === 'enroute' ? { path: remainingPath(v) } : {}),
    });
  }
  return out;
}

let started = false;
export function startPartnerSim() {
  if (started) return;
  started = true;
  let tick = 0;
  let last = Date.now();
  let running = false;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    const now = Date.now();
    const dt = Math.min(5, (now - last) / 1000);
    last = now;
    tick++;
    try {
      const alerts = await partners.liveAgencyAlerts();
      const liveRefs = new Set(alerts.map((a) => a.ref));
      for (const ref of vehicles.keys()) if (!liveRefs.has(ref)) vehicles.delete(ref);
      for (const a of alerts) {
        await stepOne(a, dt).catch((err) => {
          if (err?.status !== 409) logger.warn({ err: err.message, alert: a.ref }, '[partners] step failed');
        });
        const v = vehicles.get(a.ref);
        if (v) v.alert = a;
      }
      if (vehicles.size) fanout.partnerPositions({ at: nowIso(), vehicles: frame({ withPaths: tick % 3 === 0 }), withPaths: tick % 3 === 0 });
    } catch (err) {
      logger.warn({ err: err.message }, '[partners] tick failed');
    } finally {
      running = false;
    }
  }, 1000);
  timer.unref();
  bus.on('sim:reset', () => { vehicles.clear(); });
}
