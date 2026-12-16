/**
 * Major incidents — several incidents at one place and time, run as one event.
 *
 * engines/cluster.js says which incidents belong together. This is what the platform does
 * about it, so that a collision, the car on fire behind it and the shunt in the queue are one
 * picture rather than three competing ones:
 *
 *   LINK       the incidents share a record (`incident_clusters`), each says so on its AI log
 *   ALERT      once, to the duty officer: not three popups for one event
 *   CREW UP    an incident with more patients than one ambulance carries gets a second
 *   SPREAD     hospital ranking changes to surge weights (engines/hospital.js), so the nearest
 *              ED is not handed every patient from the same road
 *   SHOW       the console draws one ring and one panel, the partner apps see the whole scene
 *
 * Every incident stays an ordinary incident: its own ambulance, clock, AI log and report. The
 * cluster is a layer over them, and removing it would change nothing they recorded.
 */

import { randomBytes } from 'node:crypto';
import { pool, one, many } from '../lib/db.js';
import { nowIso } from '../lib/clock.js';
import { bus } from '../lib/bus.js';
import { logger } from '../lib/logger.js';
import { audit } from '../lib/audit.js';
import { notFound } from '../lib/errors.js';
import { jurisdiction } from '../config/jurisdiction.js';
import { pocFleet } from '../config/poc.js';
import { clusterIncidents } from '../engines/cluster.js';
import { CAMERAS } from '../data/reference/cameras.js';

/** Cameras whose own AI pushes to ERSS (cameras.js `edge`) — their incidents never cluster. */
const EDGE_CAMERAS = CAMERAS.filter((c) => c.edge).map((c) => c.id);
import * as incidentsRepo from '../repos/incidents.js';
import * as fanout from '../realtime/fanout.js';
import { raise, kindLabel } from './alerts.js';
import * as decisions from './decisions.js';
import * as dispatch from './dispatch.js';
import { reannounce } from './partners.js';
import { SYSTEM } from './actor.js';

/** One ambulance carries this many; more than that and the AI sends a second. */
const PATIENTS_PER_AMBULANCE = 2;

const AI_DISPATCH = Object.freeze({
  id: null, ref: 'AI-DISPATCH', name: 'AI dispatch', role: 'system', kind: 'system',
  agencyCode: 'DCAS', agencyId: null, unitId: null, zoneScope: [],
});

const ACTIVE = `('offered','acknowledged','enroute','onscene','transporting','at_hospital','resolved_on_scene')`;

const newRef = () => {
  const d = new Date(Date.now() + 4 * 3600_000).toISOString().slice(2, 10).replace(/-/g, '');
  return `MI-${d}-${randomBytes(2).toString('hex').toUpperCase()}`;
};

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * Evaluations run one after another: three cameras raising three incidents within a second
 * must produce one cluster, not three racing to create it.
 */
let queue = Promise.resolve();
const schedule = () => {
  queue = queue.then(evaluate).catch((err) => logger.warn({ err: err.message }, '[clusters] evaluation failed'));
  return queue;
};

async function evaluate() {
  const rows = await many(
    `SELECT i.id, i.ref, i.kind, i.priority, i.patients_count, i.reported_at, i.cluster_id,
            ST_X(i.geom) AS lng, ST_Y(i.geom) AS lat
       FROM incidents i
      WHERE NOT i.is_seed AND NOT i.is_resting AND i.state NOT IN ('closed', 'cancelled')
        AND i.reported_at > now() - interval '40 minutes'
        -- An edge device's incident is never part of a road event: two falls at one exhibition
        -- stand ten minutes apart are two visitors, not one scene, and several people down at
        -- once already arrive as ONE incident with its patient count (services/ingest.js).
        AND NOT EXISTS (SELECT 1 FROM incident_timeline t WHERE t.incident_id = i.id
              AND t.stage = 'reported' AND t.detail->>'detectedBy' = ANY($1::text[]))`,
    [EDGE_CAMERAS],
  );
  const at = nowIso();
  const result = clusterIncidents({
    incidents: rows.map((r) => ({
      ref: r.ref, kind: r.kind, priority: r.priority, patients: r.patients_count,
      reportedAt: new Date(r.reported_at).toISOString(), lng: r.lng, lat: r.lat,
    })),
    rules: { majorPatients: jurisdiction.dispatch.mciThreshold },
    window: { from: rows[0]?.reported_at ? new Date(rows[0].reported_at).toISOString() : at, to: at },
  });

  for (const c of result.value.clusters) {
    const members = rows.filter((r) => c.refs.includes(r.ref));
    const existingId = members.find((m) => m.cluster_id)?.cluster_id ?? null;
    const before = existingId ? await one('SELECT id, ref, level, incident_count FROM incident_clusters WHERE id = $1', [existingId]) : null;
    const ref = before?.ref ?? newRef();
    const row = await one(
      `INSERT INTO incident_clusters (ref, level, centre, radius_m, spread_m, incident_count, patients, declared_at)
       VALUES ($1,$2,ST_SetSRID(ST_MakePoint($3,$4),4326),$5,$6,$7,$8,$9)
       ON CONFLICT (ref) DO UPDATE SET level = EXCLUDED.level, centre = EXCLUDED.centre, radius_m = EXCLUDED.radius_m,
         spread_m = EXCLUDED.spread_m, incident_count = EXCLUDED.incident_count, patients = EXCLUDED.patients
       RETURNING id, ref, level`,
      [ref, c.level, c.centre[0], c.centre[1], c.radiusM, c.spreadM, c.count, c.patients, at],
    );
    const unlinked = members.filter((m) => m.cluster_id !== row.id);
    if (unlinked.length) await pool.query('UPDATE incidents SET cluster_id = $1 WHERE id = ANY($2::uuid[])', [row.id, unlinked.map((m) => m.id)]);

    const grew = !before || before.incident_count !== c.count || before.level !== c.level;
    if (!grew) continue;

    for (const m of members) {
      decisions.note(m.ref, 'cluster', `Linked to ${c.level === 'major' ? 'major incident' : 'incident group'} ${row.ref}: ${plural(c.count, 'incident')}, ${plural(c.patients, 'patient')} within ${c.spreadM} m. Ambulances are allocated across them, none twice, and hospitals share the load.`, 'good');
    }
    for (const m of unlinked) {
      const tl = await incidentsRepo.insertTimeline(pool, m.id, {
        ts: at, stage: 'cluster_linked', label: `Linked to ${row.ref} — ${plural(c.count, 'incident')} within ${c.spreadM} m`,
        actorKind: 'system', actorId: 'AI-DISPATCH', agencyCode: 'DCAS', detail: { clusterRef: row.ref, level: c.level },
      });
      fanout.incidentTimeline(m.ref, tl);
    }

    // One alert for the event, not one per incident: a new key only when the event grows.
    raise({
      key: `cluster:${row.ref}:${c.level}:${c.count}`,
      level: 'critical',
      category: 'major incident',
      title: c.level === 'major'
        ? `Major incident ${row.ref} — ${plural(c.count, 'incident')} within ${c.spreadM} m`
        : `${plural(c.count, 'incident')} linked — ${c.spreadM} m apart`,
      body: `${plural(c.patients, 'patient')}: ${c.kinds.map(kindLabel).join(', ')}. Ambulances, hospitals, Civil Defence and Police are being coordinated as one event.`,
      speech: c.level === 'major'
        ? `Major incident declared. ${plural(c.count, 'incident')} within ${c.spreadM} metres, ${plural(c.patients, 'patient')}.`
        : `${plural(c.count, 'incident')} linked at the same location.`,
      popup: true,
      priority: c.topPriority,
      actions: [{ kind: 'open_cluster', label: 'Open major incident', payload: { clusterRef: row.ref } }],
    });
    if (!before) {
      await audit({ action: 'cluster.declared', entity: 'cluster', entityId: row.ref, actor: { id: null, ref: 'AI-DISPATCH' }, payload: { incidents: c.refs, level: c.level } });
      logger.info({ cluster: row.ref, incidents: c.refs, level: c.level }, '[clusters] linked');
    }
    await crewUp(c.refs);
    await reannounce(c.refs);
    await publish(row.ref);
  }
}

/**
 * The second ambulance. An incident in a group with more patients than a crew can carry, and
 * one crew on it, gets the next best free one, but only once EVERY incident in the group has
 * its first. A second crew at a collision is no use to the patients at the fire next to it who
 * have none, and the nearest crew left is exactly the one the fire should get.
 */
async function crewUp(refs) {
  const list = await many(
    `SELECT i.ref, i.patients_count, i.priority,
            (SELECT COUNT(*)::int FROM assignments a WHERE a.incident_id = i.id AND a.state IN ${ACTIVE}) AS active
       FROM incidents i WHERE i.ref = ANY($1::text[]) ORDER BY i.priority, i.reported_at`,
    [refs],
  );
  if (list.some((i) => i.active === 0)) return;
  const roster = pocFleet();
  const free = (await one(
    `SELECT COUNT(*)::int AS n FROM units u
      WHERE u.archived_at IS NULL AND u.status IN ('available','standby')
        AND ($1::text[] IS NULL OR u.ref = ANY($1::text[]))`,
    [roster],
  )).n;
  let spare = free;
  for (const i of list) {
    if (spare <= 0 || i.active !== 1 || i.patients_count <= PATIENTS_PER_AMBULANCE) continue;
    if (crewedUp.has(i.ref)) continue;
    crewedUp.add(i.ref);
    try {
      const inc = await dispatch.loadIncident(i.ref, SYSTEM);
      const on = await many(`SELECT u.ref FROM assignments a JOIN units u ON u.id = a.unit_id WHERE a.incident_id = $1 AND a.state IN ${ACTIVE}`, [inc.id]);
      const rec = await dispatch.recommendFor(inc, { excludeRefs: on.map((u) => u.ref) });
      const top = rec.value?.recommendations?.[0];
      if (!top) continue;
      await dispatch.commitDispatch(i.ref, { unitRef: top.unitRef, excludeRefs: on.map((u) => u.ref) }, AI_DISPATCH);
      decisions.note(i.ref, 'cluster:support', `Second ambulance sent — ${top.callsign}: ${plural(i.patients_count, 'patient')} is more than one crew can carry`, 'good');
      spare -= 1;
    } catch (err) {
      logger.warn({ err: err.message, incident: i.ref }, '[clusters] second ambulance failed');
    }
  }
}
const crewedUp = new Set();

async function onClosed(summary) {
  const row = await one(
    `SELECT c.id, c.ref,
            (SELECT COUNT(*)::int FROM incidents m WHERE m.cluster_id = c.id AND m.state NOT IN ('closed','cancelled')) AS open
       FROM incidents i JOIN incident_clusters c ON c.id = i.cluster_id WHERE i.ref = $1 AND c.closed_at IS NULL`,
    [summary.ref],
  );
  if (!row) return;
  if (row.open === 0) {
    await pool.query('UPDATE incident_clusters SET closed_at = now() WHERE id = $1', [row.id]);
    logger.info({ cluster: row.ref }, '[clusters] closed');
  }
  await publish(row.ref);
}

// ── The picture ──────────────────────────────────────────────────────────────

export async function view(ref, { liveFor = () => null } = {}) {
  const c = await one(
    `SELECT c.id, c.ref, c.level, c.radius_m, c.spread_m, c.incident_count, c.patients, c.declared_at, c.closed_at,
            ST_X(c.centre) AS lng, ST_Y(c.centre) AS lat
       FROM incident_clusters c WHERE c.ref = $1`,
    [ref],
  );
  if (!c) throw notFound('Major incident');
  const [incidents, assignments, partners] = await Promise.all([
    many(
      `SELECT i.ref, i.kind, i.priority, i.state, i.patients_count, i.chief_complaint, i.access_note, i.reported_at,
              i.first_onscene_at, i.closed_at, ST_X(i.geom) AS lng, ST_Y(i.geom) AS lat
         FROM incidents i WHERE i.cluster_id = $1 ORDER BY i.reported_at`,
      [c.id],
    ),
    many(
      `SELECT a.ref, a.state, a.eta_predicted_at, a.is_primary, i.ref AS incident_ref, u.ref AS unit_ref, u.callsign, u.kind,
              h.ref AS hospital_ref, h.name AS hospital_name
         FROM assignments a JOIN incidents i ON i.id = a.incident_id JOIN units u ON u.id = a.unit_id
         LEFT JOIN hospitals h ON h.id = a.hospital_id
        WHERE i.cluster_id = $1 AND a.state NOT IN ('declined','cancelled','timed_out')
        ORDER BY a.offered_at`,
      [c.id],
    ),
    many(
      `SELECT p.ref, p.party, p.state, p.unit_callsign, p.unit_kind, p.post_name, p.acknowledged_at, p.payload, p.simulated,
              i.ref AS incident_ref, h.ref AS hospital_ref, h.name AS hospital_name, h.ed_beds, h.ed_occupied
         FROM partner_alerts p JOIN incidents i ON i.id = p.incident_id LEFT JOIN hospitals h ON h.id = p.hospital_id
        WHERE i.cluster_id = $1
        ORDER BY p.alerted_at`,
      [c.id],
    ),
  ]);

  const liveAmbulance = (a) => ['offered', 'acknowledged', 'enroute', 'onscene', 'transporting', 'at_hospital', 'resolved_on_scene'].includes(a.state);

  // Hospitals, by department: how many this group is sending there, which is the whole point.
  const hospitals = new Map();
  for (const p of partners.filter((x) => x.party === 'HOSPITAL' && x.state !== 'stood_down')) {
    const h = hospitals.get(p.hospital_ref) ?? {
      ref: p.hospital_ref, name: p.hospital_name, edLoadPct: p.ed_beds ? Math.round((p.ed_occupied / p.ed_beds) * 100) : null,
      expected: 0, inbound: 0, acknowledged: 0, bays: [],
    };
    if (p.state === 'heads_up') h.expected += 1;
    else h.inbound += 1;
    if (p.acknowledged_at && p.state !== 'heads_up') h.acknowledged += 1;
    if (p.payload?.bay) h.bays.push(p.payload.bay);
    hospitals.set(p.hospital_ref, h);
  }

  return {
    ref: c.ref,
    level: c.level,
    centre: [c.lng, c.lat],
    radiusM: c.radius_m,
    spreadM: c.spread_m,
    incidentCount: c.incident_count,
    patients: c.patients,
    declaredAt: new Date(c.declared_at).toISOString(),
    closedAt: c.closed_at ? new Date(c.closed_at).toISOString() : null,
    incidents: incidents.map((i) => ({
      ref: i.ref,
      kind: i.kind,
      kindLabel: kindLabel(i.kind),
      priority: i.priority,
      state: i.state,
      patients: i.patients_count,
      complaint: i.chief_complaint,
      place: i.access_note?.split(' — ').slice(1).join(' — ') || null,
      position: [i.lng, i.lat],
      reportedAt: new Date(i.reported_at).toISOString(),
      firstOnsceneAt: i.first_onscene_at ? new Date(i.first_onscene_at).toISOString() : null,
      closedAt: i.closed_at ? new Date(i.closed_at).toISOString() : null,
      ambulances: assignments.filter((a) => a.incident_ref === i.ref).map((a) => ({
        ref: a.ref, unitRef: a.unit_ref, callsign: a.callsign, kind: a.kind, state: a.state,
        etaAt: a.eta_predicted_at ? new Date(a.eta_predicted_at).toISOString() : null,
        hospital: a.hospital_ref ? { ref: a.hospital_ref, name: a.hospital_name } : null,
        live: liveFor(a.ref),
      })),
    })),
    ambulancesActive: assignments.filter(liveAmbulance).length,
    agencies: partners.filter((p) => p.party !== 'HOSPITAL').map((p) => ({
      ref: p.ref, party: p.party, partyName: p.party === 'CIVIL_DEFENCE' ? 'Civil Defence' : 'Police', state: p.state,
      callsign: p.unit_callsign, unitKind: p.unit_kind, post: p.post_name, incidentRef: p.incident_ref,
      etaSec: p.payload?.etaSec ?? null, simulated: p.simulated,
    })),
    hospitals: [...hospitals.values()],
  };
}

/** Active groups, and any that closed in the last two minutes so the ending can be read. */
export async function active(opts) {
  const rows = await many(
    `SELECT ref FROM incident_clusters WHERE closed_at IS NULL OR closed_at > now() - interval '2 minutes' ORDER BY declared_at DESC LIMIT 6`,
  );
  return Promise.all(rows.map((r) => view(r.ref, opts)));
}

const publish = (ref) => fanout.clusterUpdate({ ref, at: nowIso() });

// ── Wiring ───────────────────────────────────────────────────────────────────

let wired = false;
export function wireClusters() {
  if (wired) return;
  wired = true;
  bus.on('incident:new', (s) => { if (!s.isResting) void schedule(); });
  bus.on('incident:closed', (s) => { void onClosed(s).catch((err) => logger.warn({ err: err.message }, '[clusters] close failed')); });
  // An ambulance was just sent: this is when a big incident in a group can take a second one.
  bus.on('assignment:offer', ({ incident }) => {
    if (!incident?.ref) return;
    void one('SELECT c.ref, c.id FROM incidents i JOIN incident_clusters c ON c.id = i.cluster_id WHERE i.ref = $1 AND c.closed_at IS NULL', [incident.ref])
      .then(async (c) => {
        if (!c) return;
        const refs = (await many('SELECT ref FROM incidents WHERE cluster_id = $1', [c.id])).map((r) => r.ref);
        await crewUp(refs);
        await publish(c.ref);
      })
      .catch((err) => logger.warn({ err: err.message }, '[clusters] after dispatch failed'));
  });
  bus.on('assignment:update', ({ incidentRef }) => {
    void one('SELECT c.ref FROM incidents i JOIN incident_clusters c ON c.id = i.cluster_id WHERE i.ref = $1 AND c.closed_at IS NULL', [incidentRef])
      .then((c) => { if (c) publish(c.ref); })
      .catch(() => {});
  });
  bus.on('sim:reset', () => { crewedUp.clear(); });
}
