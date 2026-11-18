/**
 * The partner apps' working record — what a hospital, Civil Defence and the Police have been
 * told about an incident, and what they have done about it. docs/15.
 *
 * Two kinds of party, one table (`partner_alerts`):
 *
 *   HOSPITAL        told twice. A HEADS-UP the moment a camera raises a serious incident, to the
 *                   department the hospital engine would choose now: provisional, but it is
 *                   minutes more warning than the pre-alert gives. Then the PRE-ALERT when the
 *                   crew leaves for it (services/prealert.js), with the ETA, the patient and
 *                   what to have ready. Only the hospital concerned sees either.
 *   AGENCY          Civil Defence and the Police, alerted when the correlation engine says the
 *                   incident needs them, with its reasons, the wind, who else is coming and
 *                   which vehicle is nearest. They answer: acknowledged, en route, on scene,
 *                   under control, stood down.
 *
 * A party with its app open answers for itself. With no app open the trial's simulated party
 * answers instead (sim/partners.js), and every row it touches is marked `simulated`: rule 8,
 * no screen presents synthesised data as real.
 *
 * Writes go through here and are fanned out as `partner:update` — a ping, not the record:
 * each app refetches its own board over REST, so a dropped socket costs liveness, never truth.
 */

import { randomBytes } from 'node:crypto';
import { pool, one, many, transaction } from '../lib/db.js';
import { nowIso } from '../lib/clock.js';
import { bus } from '../lib/bus.js';
import { logger } from '../lib/logger.js';
import { audit } from '../lib/audit.js';
import { conflict, notFound } from '../lib/errors.js';
import { poc } from '../config/poc.js';
import * as incidentsRepo from '../repos/incidents.js';
import * as fanout from '../realtime/fanout.js';
import { room } from '../realtime/index.js';
import { metresBetween } from '../engines/cluster.js';
import { kindLabel } from './alerts.js';
import * as dispatch from './dispatch.js';
import * as decisions from './decisions.js';
import { SYSTEM, auditActor } from './actor.js';

export const AGENCY_PARTIES = ['CIVIL_DEFENCE', 'POLICE'];
const LIVE_STATES_SQL = `p.closed_at IS NULL`;

const PARTY_NAME = { HOSPITAL: 'Hospital', CIVIL_DEFENCE: 'Civil Defence', POLICE: 'Police' };

/** Heads-ups are for what a department would actually clear a bay for. */
const HEADS_UP_PRIORITIES = new Set(['P1', 'P2']);

const newRef = () => `PA-${randomBytes(3).toString('hex').toUpperCase()}`;

const SELECT = `
  SELECT p.*, i.ref AS incident_ref, i.kind, i.priority, i.state AS incident_state, i.chief_complaint,
         i.access_note, i.patients_count, i.reported_at, ST_X(i.geom) AS lng, ST_Y(i.geom) AS lat,
         z.name AS zone_name, h.ref AS hospital_ref, h.name AS hospital_name,
         c.ref AS cluster_ref, c.level AS cluster_level, c.incident_count AS cluster_incidents,
         c.patients AS cluster_patients, c.spread_m AS cluster_spread_m
    FROM partner_alerts p
    JOIN incidents i ON i.id = p.incident_id
    LEFT JOIN zones z ON z.id = i.zone_id
    LEFT JOIN hospitals h ON h.id = p.hospital_id
    LEFT JOIN incident_clusters c ON c.id = i.cluster_id AND c.closed_at IS NULL`;

const iso = (v) => (v ? new Date(v).toISOString() : null);

/** "Multi-vehicle collision — Al Ruwayyah St, eastbound" → the part after the dash. */
function placeOf(r) {
  const fromNote = r.access_note?.split(' — ').slice(1).join(' — ');
  return fromNote || r.zone_name || 'the carriageway';
}

export function shape(r) {
  return {
    ref: r.ref,
    party: r.party,
    partyName: PARTY_NAME[r.party] ?? r.party,
    state: r.state,
    live: !r.closed_at,
    incidentRef: r.incident_ref,
    assignmentRef: r.assignment_ref ?? null,
    priority: r.priority,
    kind: r.kind,
    kindLabel: kindLabel(r.kind),
    complaint: r.chief_complaint,
    place: placeOf(r),
    zoneName: r.zone_name ?? null,
    position: [r.lng, r.lat],
    patients: r.patients_count,
    reportedAt: iso(r.reported_at),
    hospital: r.hospital_ref ? { ref: r.hospital_ref, name: r.hospital_name } : null,
    unit: r.unit_ref ? { ref: r.unit_ref, callsign: r.unit_callsign, kind: r.unit_kind, post: r.post_name } : null,
    cluster: r.cluster_ref ? {
      ref: r.cluster_ref, level: r.cluster_level, incidents: r.cluster_incidents,
      patients: r.cluster_patients, spreadM: r.cluster_spread_m,
    } : null,
    payload: r.payload ?? {},
    alertedAt: iso(r.alerted_at),
    acknowledgedAt: iso(r.acknowledged_at),
    acknowledgedBy: r.acknowledged_by ?? null,
    enrouteAt: iso(r.enroute_at),
    onsceneAt: iso(r.onscene_at),
    controlledAt: iso(r.controlled_at),
    closedAt: iso(r.closed_at),
    simulated: r.simulated,
  };
}

export async function byRef(ref) {
  const r = await one(`${SELECT} WHERE p.ref = $1`, [ref]);
  return r ? shape(r) : null;
}

export async function forIncident(incidentRef) {
  const rows = await many(`${SELECT} WHERE i.ref = $1 ORDER BY p.alerted_at, p.ref`, [incidentRef]);
  return rows.map(shape);
}

/** Civil Defence or Police alerts still open, oldest first — sim/partners.js walks these. */
export async function liveAgencyAlerts() {
  const rows = await many(`${SELECT} WHERE p.party = ANY($1::text[]) AND ${LIVE_STATES_SQL} ORDER BY p.alerted_at`, [AGENCY_PARTIES]);
  return rows.map(shape);
}

function roomsFor(alert) {
  return [
    room.consoleFleet,
    room.incident(alert.incidentRef),
    alert.party === 'HOSPITAL'
      ? alert.hospital && room.hospital(alert.hospital.ref)
      : room.agency(alert.party),
  ].filter(Boolean);
}

async function announce(alertRef) {
  const a = await byRef(alertRef);
  if (a) fanout.partnerUpdate(roomsFor(a), { ref: a.ref, party: a.party, incidentRef: a.incidentRef, hospitalRef: a.hospital?.ref ?? null, state: a.state, at: nowIso() });
  return a;
}

/** Every partner alert on these incidents, pinged again: a cluster changed around them. */
export async function reannounce(incidentRefs) {
  const rows = await many(`${SELECT} WHERE i.ref = ANY($1::text[]) AND ${LIVE_STATES_SQL}`, [incidentRefs]);
  for (const r of rows.map(shape)) {
    fanout.partnerUpdate(roomsFor(r), { ref: r.ref, party: r.party, incidentRef: r.incidentRef, hospitalRef: r.hospital?.ref ?? null, state: r.state, at: nowIso() });
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
//  Civil Defence and Police
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Which vehicle answers. In the trial these are simulated partner vehicles held at forward
 * posts in the catchment (config/poc.js), since the seed puts the nearest real fire station
 * 9 km from the corridor. Outside the trial: the nearest free unit of the agency. Neither path
 * changes the `units` table: partner vehicles are not part of the ambulance fleet.
 */
async function chooseVehicle(party, kind, lng, lat) {
  const inUse = new Set((await many(
    `SELECT unit_ref FROM partner_alerts WHERE party = $1 AND closed_at IS NULL AND unit_ref IS NOT NULL`, [party],
  )).map((r) => r.unit_ref));

  if (poc.enabled) {
    const free = (poc.partnerPosts?.[party] ?? []).filter((p) => !inUse.has(p.unitRef))
      .sort((a, b) => metresBetween([a.lng, a.lat], [lng, lat]) - metresBetween([b.lng, b.lat], [lng, lat]));
    const want = party === 'CIVIL_DEFENCE' ? (kind === 'fire_related' ? 'FIRE' : 'RESCUE') : null;
    const post = free.find((p) => !want || p.kind === want) ?? free[0];
    if (post) {
      const u = await one('SELECT ref, callsign, kind FROM units WHERE ref = $1', [post.unitRef]);
      if (u) return { ref: u.ref, callsign: u.callsign, kind: u.kind, post: post.name, start: [post.lng, post.lat] };
    }
  }
  const u = await one(
    `SELECT u.ref, u.callsign, u.kind, s.name AS station, ST_X(u.current_geom) AS lng, ST_Y(u.current_geom) AS lat
       FROM units u JOIN agencies a ON a.id = u.agency_id LEFT JOIN stations s ON s.id = u.home_station_id
      WHERE a.code = $1 AND u.archived_at IS NULL AND u.current_geom IS NOT NULL
        AND u.status IN ('available','standby') AND NOT (u.ref = ANY($2::text[]))
      ORDER BY u.current_geom <-> ST_SetSRID(ST_MakePoint($3,$4),4326) LIMIT 1`,
    [party, [...inUse], lng, lat],
  );
  return u ? { ref: u.ref, callsign: u.callsign, kind: u.kind, post: u.station ?? null, start: [u.lng, u.lat] } : null;
}

async function alertAgencies(summary) {
  const inc = await dispatch.loadIncident(summary.ref, SYSTEM);
  const corr = await dispatch.correlationFor(inc);
  const value = corr.value;
  const wanted = (value?.recommendedAgencies ?? []).filter((a) => AGENCY_PARTIES.includes(a.code));
  if (!wanted.length) return;

  const at = nowIso();
  for (const need of wanted) {
    const key = `agency:${summary.ref}:${need.code}`;
    if (await one('SELECT 1 FROM partner_alerts WHERE key = $1', [key])) continue;
    const vehicle = await chooseVehicle(need.code, inc.kind, inc.lng, inc.lat);
    const payload = {
      why: need.reasons,
      wind: value.wind ?? null,
      population: value.populationWithin ?? [],
      sensitive: (value.sensitiveSites ?? []).slice(0, 4),
      start: vehicle?.start ?? null,
      accessNote: inc.access_note ?? null,
    };
    const ref = newRef();
    const { row: notified, slaSec } = await transaction(async (c) => {
      await c.query(
        `INSERT INTO partner_alerts (ref, key, incident_id, party, state, unit_ref, unit_callsign, unit_kind, post_name, payload, alerted_at)
         VALUES ($1,$2,$3,$4,'alerted',$5,$6,$7,$8,$9,$10) ON CONFLICT (key) DO NOTHING`,
        [ref, key, inc.id, need.code, vehicle?.ref ?? null, vehicle?.callsign ?? null, vehicle?.kind ?? null, vehicle?.post ?? null, JSON.stringify(payload), at],
      );
      // The measured SLA clock starts when they are told, not when an ambulance is sent.
      const rows = await incidentsRepo.insertNotifications(c, inc.id, [need.code], at, 'partner_app');
      if (!rows.length) return { row: null, slaSec: null };
      await incidentsRepo.updateIncident(c, inc.id, { addAgencies: rows.map((n) => n.code) });
      const row = await incidentsRepo.insertTimeline(c, inc.id, {
        ts: at, stage: 'agency_notified',
        label: `${PARTY_NAME[need.code]} alerted in the partner app — acknowledge within ${rows[0].slaSec} s`,
        actorKind: 'system', actorId: 'SYSTEM', agencyCode: need.code, detail: { reasons: need.reasons, slaSec: rows[0].slaSec },
      });
      return { row, slaSec: rows[0].slaSec };
    });
    if (notified) {
      fanout.incidentTimeline(summary.ref, notified);
      fanout.agencyNotified(need.code, { incidentRef: summary.ref, agency: need.code, at, slaSec });
    }
    decisions.note(summary.ref, `partner:${need.code}:alerted`, `${PARTY_NAME[need.code]} alerted${vehicle ? ` · ${vehicle.callsign} nearest` : ''}: ${need.reasons[0]}`, 'good');
    await announce(ref);
    logger.info({ incident: summary.ref, party: need.code, unit: vehicle?.ref }, '[partners] agency alerted');
  }
}

/** What each step records, and which step may precede it. */
const AGENCY_STEPS = {
  acknowledge: { from: ['alerted'], to: 'acknowledged', stamp: 'acknowledged_at', word: 'acknowledged' },
  enroute: { from: ['alerted', 'acknowledged'], to: 'enroute', stamp: 'enroute_at', word: 'en route' },
  onscene: { from: ['enroute'], to: 'onscene', stamp: 'onscene_at', word: 'on scene' },
  controlled: { from: ['onscene'], to: 'controlled', stamp: 'controlled_at', word: 'reports the scene under control' },
  standdown: { from: ['alerted', 'acknowledged', 'enroute', 'onscene', 'controlled'], to: 'stood_down', stamp: 'closed_at', word: 'stood down' },
};

export const agencySteps = Object.keys(AGENCY_STEPS);

/**
 * Move a Civil Defence or Police alert on a step.
 *
 * @param {string} alertRef
 * @param {keyof typeof AGENCY_STEPS} step
 * @param {object} actor  services/actor.js; a simulated party passes SYSTEM-like actors
 * @param {{ simulated?: boolean }} [opts]
 */
export async function advanceAgency(alertRef, step, actor, { simulated = false } = {}) {
  const def = AGENCY_STEPS[step];
  if (!def) throw conflict(`No such step: ${step}`);
  const before = await byRef(alertRef);
  if (!before || before.party === 'HOSPITAL') throw notFound('Alert');
  if (actor.kind === 'agency' && actor.agencyCode !== before.party) throw notFound('Alert');
  if (!def.from.includes(before.state)) throw conflict(`This alert is ${before.state.replace('_', ' ')}`);

  const at = nowIso();
  const name = before.unit?.callsign ? `${PARTY_NAME[before.party]} · ${before.unit.callsign}` : PARTY_NAME[before.party];
  // Turning out without pressing "acknowledge" first still answers the alert.
  const sets = ['state = $2', `${def.stamp} = $3`, 'acknowledged_by = COALESCE(acknowledged_by, $4)', 'simulated = simulated OR $5'];
  if (def.stamp !== 'acknowledged_at') sets.push(`acknowledged_at = COALESCE(acknowledged_at, CASE WHEN $2 = 'enroute' THEN $3::timestamptz END)`);
  await pool.query(`UPDATE partner_alerts SET ${sets.join(', ')} WHERE ref = $1`, [alertRef, def.to, at, actor.ref, simulated]);

  // The measured SLA clock stops at the first answer, however it comes.
  if (step === 'acknowledge' || (step === 'enroute' && !before.acknowledgedAt)) {
    await stopSlaClock(before, actor, at).catch((err) => logger.debug({ err: err.message }, '[partners] SLA clock already stopped'));
  }

  const sim = simulated ? ' (simulated)' : '';
  const eta = step === 'enroute' && before.payload?.etaSec ? ` — ETA ${Math.max(1, Math.round(before.payload.etaSec / 60))} min` : '';
  const row = await incidentsRepo.insertTimeline(pool, (await dispatch.loadIncident(before.incidentRef, SYSTEM)).id, {
    ts: at, stage: `partner_${def.to}`, label: `${name} ${def.word}${eta}${sim}`,
    actorKind: simulated ? 'system' : 'agency', actorId: actor.ref, agencyCode: before.party,
    detail: { alertRef, party: before.party, simulated, unitRef: before.unit?.ref ?? null },
  });
  fanout.incidentTimeline(before.incidentRef, row);
  decisions.note(before.incidentRef, `partner:${before.party}:${def.to}`, `${name} ${def.word}${eta}${sim}`, 'good');
  await audit({ action: `partner.${step}`, entity: 'incident', entityId: before.incidentRef, actor: auditActor(actor), payload: { party: before.party, alertRef, simulated } });
  // Arrivals only: five agencies acknowledging within seconds would be five interruptions, and
  // the major-incident panel already shows each answer as it lands.
  if (step === 'onscene') {
    fanout.notify([room.consoleFleet], { level: 'info', title: `${name} ${def.word}`, body: `${kindLabel(before.kind)} · ${before.place}` });
  }
  return announce(alertRef);
}

async function stopSlaClock(alert, actor, at) {
  const inc = await dispatch.loadIncident(alert.incidentRef, SYSTEM);
  await transaction(async (c) => {
    const n = await incidentsRepo.acknowledgeNotification(c, inc.id, alert.party, actor.id ?? null, at);
    if (!n) return;
    const elapsed = Math.round((Date.parse(at) - new Date(n.notified_at).getTime()) / 1000);
    await incidentsRepo.insertTimeline(c, inc.id, {
      ts: at, stage: 'agency_acknowledged',
      label: `${PARTY_NAME[alert.party]} acknowledged in ${elapsed} s — SLA ${elapsed <= n.sla_sec ? 'met' : 'breached'}`,
      actorKind: 'agency', actorId: actor.ref, agencyCode: alert.party, detail: { elapsedSec: elapsed, slaSec: n.sla_sec },
    });
  });
}

/** sim/partners.js records the planned drive, so the app and the timeline can quote its ETA. */
export async function noteDrive(alertRef, { etaSec, distanceM }) {
  await pool.query(`UPDATE partner_alerts SET payload = payload || $2::jsonb WHERE ref = $1`, [alertRef, JSON.stringify({ etaSec, distanceM })]);
}

// ═══════════════════════════════════════════════════════════════════════════════
//  Hospitals
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * The heads-up: the department the engine would choose, told as soon as the incident exists.
 * It is a prediction and says so — the destination is confirmed when the crew leaves the scene.
 */
async function headsUpHospital(summary) {
  if (!HEADS_UP_PRIORITIES.has(summary.priority)) return;
  const ranking = await dispatch.hospitalRecommendation(summary.ref, SYSTEM);
  const best = ranking.value?.hospitals?.find((h) => !h.onDiversion) ?? ranking.value?.hospitals?.[0];
  if (!best) return;
  const h = await one('SELECT id, ref, name FROM hospitals WHERE ref = $1', [best.ref]);
  if (!h) return;
  const key = `hospital:heads:${summary.ref}:${h.ref}`;
  if (await one('SELECT 1 FROM partner_alerts WHERE key = $1', [key])) return;

  const inc = await dispatch.loadIncident(summary.ref, SYSTEM);
  const payload = {
    kind: 'heads_up',
    expectedEtaSec: best.etaSec ?? null,
    distanceM: best.distanceM ?? null,
    why: best.reasoning ?? null,
    requirement: ranking.value?.requirement?.why ?? null,
    ready: readyFor(inc.kind, inc.priority),
  };
  const ref = newRef();
  await pool.query(
    `INSERT INTO partner_alerts (ref, key, incident_id, party, hospital_id, state, payload, alerted_at)
     VALUES ($1,$2,$3,'HOSPITAL',$4,'heads_up',$5,$6) ON CONFLICT (key) DO NOTHING`,
    [ref, key, inc.id, h.id, JSON.stringify(payload), nowIso()],
  );
  decisions.note(summary.ref, 'partner:HOSPITAL:heads_up', `${h.name} ED given an early heads-up: ${summary.patientsCount ?? 1} patient${(summary.patientsCount ?? 1) === 1 ? '' : 's'} likely, before any ambulance has reached the scene`, 'good');
  await announce(ref);
}

/** What the department should have ready, by what is coming in. Shared with prealert.js. */
export const READY = {
  cardiac_arrest: ['Resuscitation bay', 'Post-arrest (ROSC) team', 'Airway and ventilator'],
  cardiac: ['12-lead ECG on arrival', 'Cath-lab alert if STEMI is confirmed', 'Cardiology on call'],
  stroke: ['Stroke team', 'CT scanner on arrival', 'Thrombolysis pathway'],
  respiratory: ['Resuscitation bay', 'Oxygen and airway support', 'Nebuliser / NIV'],
  rta: ['Trauma team', 'Resuscitation bay', 'CT / FAST scan'],
  trauma_fall: ['Trauma team', 'Spinal precautions', 'X-ray / CT'],
  workplace_injury: ['Trauma assessment', 'X-ray'],
  heat_illness: ['Active cooling', 'Electrolytes and IV fluids'],
  obstetric: ['Obstetric team', 'Labour ward notified', 'Neonatal team on standby'],
  paediatric: ['Paediatric emergency team', 'Paediatric resus trolley'],
  drowning: ['Resuscitation bay', 'Airway and ventilator'],
  burns: ['Burns dressing and fluids', 'Plastic surgery on call'],
  fire_related: ['Burns team', 'Smoke-inhalation airway assessment', 'Burns dressing and fluids'],
  mass_casualty: ['Major incident plan', 'Trauma teams', 'Surge capacity'],
};
const BY_PRIORITY = { P1: ['Resuscitation bay'], P2: ['Majors cubicle'], P3: ['ED triage'], P4: ['ED triage'] };
export const readyFor = (kind, priority) => READY[kind] ?? BY_PRIORITY[priority] ?? ['ED triage'];

/**
 * The pre-alert (services/prealert.js built it): the crew has left for this hospital.
 * A heads-up already at this department becomes it, so the department sees one record
 * firming up; a heads-up at any other department stands down, with the reason.
 */
export async function hospitalPrealerted({ incidentId, hospitalId, hospitalName, assignmentRef, message }) {
  const at = nowIso();
  const heads = await one(
    `SELECT ref FROM partner_alerts WHERE incident_id = $1 AND party = 'HOSPITAL' AND hospital_id = $2
        AND assignment_ref IS NULL AND closed_at IS NULL LIMIT 1`,
    [incidentId, hospitalId],
  );
  let ref;
  const payload = JSON.stringify({ kind: 'prealert', prealertedAt: at, ...message });
  if (heads) {
    ref = heads.ref;
    await pool.query(
      `UPDATE partner_alerts SET state = 'prealerted', assignment_ref = $2, payload = payload || $3::jsonb,
              acknowledged_at = NULL, acknowledged_by = NULL WHERE ref = $1`,
      [ref, assignmentRef, payload],
    );
  } else {
    ref = newRef();
    await pool.query(
      `INSERT INTO partner_alerts (ref, key, incident_id, party, hospital_id, assignment_ref, state, payload, alerted_at)
       VALUES ($1,$2,$3,'HOSPITAL',$4,$5,'prealerted',$6,$7) ON CONFLICT (key) DO NOTHING`,
      [ref, `hospital:asg:${assignmentRef}`, incidentId, hospitalId, assignmentRef, payload, at],
    );
  }

  const others = await many(
    `SELECT p.ref, h.name FROM partner_alerts p JOIN hospitals h ON h.id = p.hospital_id
      WHERE p.incident_id = $1 AND p.party = 'HOSPITAL' AND p.hospital_id <> $2
        AND p.assignment_ref IS NULL AND p.closed_at IS NULL`,
    [incidentId, hospitalId],
  );
  for (const o of others) {
    await pool.query(
      `UPDATE partner_alerts SET state = 'stood_down', closed_at = $2, payload = payload || $3::jsonb WHERE ref = $1`,
      [o.ref, at, JSON.stringify({ standDownReason: `Patient going to ${hospitalName}` })],
    );
    await announce(o.ref);
  }
  await announce(ref);
  return ref;
}

/** A department acknowledged: read by prealert.js, which owns the patient record and timeline. */
export async function hospitalAcknowledged(alertRef, { bay, actorRef, simulated }) {
  await pool.query(
    `UPDATE partner_alerts SET state = CASE WHEN state = 'prealerted' THEN 'acknowledged' ELSE state END,
            acknowledged_at = now(), acknowledged_by = $2, simulated = simulated OR $3,
            payload = payload || $4::jsonb WHERE ref = $1`,
    [alertRef, actorRef, Boolean(simulated), JSON.stringify(bay ? { bay } : {})],
  );
  return announce(alertRef);
}

export const hospitalAlertForAssignment = async (asgRef) => one(
  `SELECT ref, acknowledged_at FROM partner_alerts WHERE assignment_ref = $1 AND party = 'HOSPITAL' LIMIT 1`, [asgRef],
);

async function onAssignment({ ref, state }) {
  if (state !== 'at_hospital' && state !== 'cleared') return;
  const a = await hospitalAlertForAssignment(ref);
  if (!a) return;
  if (state === 'at_hospital') {
    await pool.query(`UPDATE partner_alerts SET state = 'arrived', onscene_at = now() WHERE ref = $1 AND closed_at IS NULL`, [a.ref]);
  } else {
    await pool.query(`UPDATE partner_alerts SET state = 'handed_over', closed_at = now() WHERE ref = $1 AND closed_at IS NULL`, [a.ref]);
  }
  await announce(a.ref);
}

/** The incident is over: nothing is still coming, and nobody needs to stand by for it. */
async function onClosed(summary) {
  const rows = await many(
    `UPDATE partner_alerts p SET state = 'stood_down', closed_at = now(),
            payload = payload || '{"standDownReason":"Incident closed"}'::jsonb
       FROM incidents i
      WHERE i.id = p.incident_id AND i.ref = $1 AND p.closed_at IS NULL
      RETURNING p.ref`,
    [summary.ref],
  );
  for (const r of rows) await announce(r.ref);
}

// ── Boards: what each app opens on ───────────────────────────────────────────

/** Who else is on this incident, for a partner's joint picture. */
async function scenePicture(incidentRefs) {
  if (!incidentRefs.length) return new Map();
  const [ambulances, partners] = await Promise.all([
    many(
      `SELECT i.ref AS incident_ref, a.ref, a.state, a.eta_predicted_at, u.callsign, u.kind, h.name AS hospital
         FROM assignments a JOIN incidents i ON i.id = a.incident_id JOIN units u ON u.id = a.unit_id
         LEFT JOIN hospitals h ON h.id = a.hospital_id
        WHERE i.ref = ANY($1::text[]) AND a.state IN ('offered','acknowledged','enroute','onscene','transporting','at_hospital','resolved_on_scene')`,
      [incidentRefs],
    ),
    many(
      `SELECT i.ref AS incident_ref, p.party, p.state, p.unit_callsign
         FROM partner_alerts p JOIN incidents i ON i.id = p.incident_id
        WHERE i.ref = ANY($1::text[]) AND p.party <> 'HOSPITAL' AND p.closed_at IS NULL`,
      [incidentRefs],
    ),
  ]);
  const out = new Map(incidentRefs.map((r) => [r, { ambulances: [], partners: [] }]));
  for (const a of ambulances) {
    out.get(a.incident_ref).ambulances.push({
      ref: a.ref, callsign: a.callsign, kind: a.kind, state: a.state, etaAt: iso(a.eta_predicted_at), hospital: a.hospital ?? null,
    });
  }
  for (const p of partners) {
    out.get(p.incident_ref).partners.push({ party: p.party, partyName: PARTY_NAME[p.party], state: p.state, callsign: p.unit_callsign });
  }
  return out;
}

async function withScene(alerts) {
  const scene = await scenePicture([...new Set(alerts.filter((a) => a.live).map((a) => a.incidentRef))]);
  return alerts.map((a) => ({ ...a, scene: scene.get(a.incidentRef) ?? null }));
}

/** The emergency department's board: only ever its own alerts. */
export async function hospitalBoard(hospitalRef, { liveFor = () => null, pathFor = () => null } = {}) {
  const hospital = await one(
    `SELECT h.ref, h.name, h.area, h.ed_beds, h.ed_occupied, h.on_diversion, h.capabilities, ST_X(h.geom) AS lng, ST_Y(h.geom) AS lat,
            (SELECT COUNT(*)::int FROM assignments a WHERE a.hospital_id = h.id AND a.state = 'transporting') AS inbound
       FROM hospitals h WHERE h.ref = $1`,
    [hospitalRef],
  );
  if (!hospital) throw notFound('Hospital');
  const [live, history] = await Promise.all([
    many(`${SELECT} WHERE h.ref = $1 AND ${LIVE_STATES_SQL} ORDER BY p.alerted_at`, [hospitalRef]),
    many(`${SELECT} WHERE h.ref = $1 AND p.closed_at IS NOT NULL AND p.closed_at > now() - interval '24 hours' ORDER BY p.closed_at DESC LIMIT 20`, [hospitalRef]),
  ]);
  const alerts = await withScene(live.map(shape));
  const positioned = await Promise.all(alerts.map(async (a) => {
    if (!a.assignmentRef) return a;
    const u = await one(
      `SELECT u.ref, u.callsign, u.kind, u.status, ST_X(u.current_geom) AS lng, ST_Y(u.current_geom) AS lat, u.current_heading AS heading
         FROM assignments x JOIN units u ON u.id = x.unit_id WHERE x.ref = $1`,
      [a.assignmentRef],
    );
    return { ...a, ambulance: u ?? null, liveDrive: liveFor(a.assignmentRef), path: pathFor(a.assignmentRef) };
  }));
  return {
    hospital: {
      ref: hospital.ref, name: hospital.name, area: hospital.area, edBeds: hospital.ed_beds, edOccupied: hospital.ed_occupied,
      onDiversion: hospital.on_diversion, capabilities: hospital.capabilities, position: [hospital.lng, hospital.lat], inbound: hospital.inbound,
    },
    alerts: positioned,
    history: history.map(shape),
    serverTime: nowIso(),
  };
}

/** The Civil Defence or Police board: only ever that agency's alerts. */
export async function agencyBoard(party) {
  const [live, history] = await Promise.all([
    many(`${SELECT} WHERE p.party = $1 AND ${LIVE_STATES_SQL} ORDER BY p.alerted_at`, [party]),
    many(`${SELECT} WHERE p.party = $1 AND p.closed_at IS NOT NULL AND p.closed_at > now() - interval '24 hours' ORDER BY p.closed_at DESC LIMIT 20`, [party]),
  ]);
  return { party, partyName: PARTY_NAME[party], alerts: await withScene(live.map(shape)), history: history.map(shape), serverTime: nowIso() };
}

/** A department tells the platform how full it is. The hospital engine reads it immediately. */
const touchedDiversion = new Set();
const touchedOccupancy = new Map();

export async function setHospitalStatus(hospitalRef, { onDiversion, edOccupied }, actor) {
  const before = await one('SELECT id, name, ed_beds, ed_occupied, on_diversion FROM hospitals WHERE ref = $1', [hospitalRef]);
  if (!before) throw notFound('Hospital');
  if (typeof onDiversion === 'boolean' && onDiversion !== before.on_diversion) {
    touchedDiversion.add(hospitalRef);
    await pool.query('UPDATE hospitals SET on_diversion = $2 WHERE ref = $1', [hospitalRef, onDiversion]);
    fanout.notify([room.consoleFleet], {
      level: onDiversion ? 'warning' : 'info',
      title: `${before.name} ${onDiversion ? 'is on diversion' : 'is taking patients again'}`,
      body: onDiversion ? 'The AI will not send ambulances there until it comes off diversion.' : 'Back in the AI\'s hospital ranking.',
    });
  }
  if (Number.isInteger(edOccupied)) {
    if (!touchedOccupancy.has(hospitalRef)) touchedOccupancy.set(hospitalRef, before.ed_occupied);
    await pool.query('UPDATE hospitals SET ed_occupied = LEAST(GREATEST($2, 0), ed_beds) WHERE ref = $1', [hospitalRef, edOccupied]);
  }
  await audit({ action: 'hospital.status', entity: 'hospital', entityId: hospitalRef, actor: auditActor(actor), payload: { onDiversion, edOccupied } });
}

// ═══════════════════════════════════════════════════════════════════════════════
//  Wiring
// ═══════════════════════════════════════════════════════════════════════════════

let wired = false;
export function wirePartners() {
  if (wired) return;
  wired = true;
  bus.on('incident:new', (s) => {
    if (s.isResting) return;
    void alertAgencies(s).catch((err) => logger.warn({ err: err.message, incident: s.ref }, '[partners] agency alert failed'));
    void headsUpHospital(s).catch((err) => logger.warn({ err: err.message, incident: s.ref }, '[partners] heads-up failed'));
  });
  bus.on('assignment:update', (p) => {
    void onAssignment(p).catch((err) => logger.warn({ err: err.message, asg: p.ref }, '[partners] hospital step failed'));
  });
  bus.on('incident:closed', (s) => {
    void onClosed(s).catch((err) => logger.warn({ err: err.message, incident: s.ref }, '[partners] close failed'));
  });
  // A PoC restart puts any department a demonstration changed back as it was.
  bus.on('sim:reset', () => {
    void (async () => {
      for (const ref of touchedDiversion) await pool.query('UPDATE hospitals SET on_diversion = false WHERE ref = $1', [ref]);
      touchedDiversion.clear();
      for (const [ref, occupied] of touchedOccupancy) await pool.query('UPDATE hospitals SET ed_occupied = $2 WHERE ref = $1', [ref, occupied]);
      touchedOccupancy.clear();
    })().catch((err) => logger.warn({ err: err.message }, '[partners] restoring hospitals failed'));
  });
}
