/**
 * Edge ingest — an edge device's own AI raising a detection, and sending the proof.
 *
 * The contract is integrations/edge-video-analytics (v0.2). One physical event is one
 * `eventId`, chosen by the device and reused on every retry, so a retry is never a second
 * incident. The device reports in phases:
 *
 *   fall          somebody went down — the detection starts (sensor → still) and the room
 *                 watches the stillness being counted on the device's clock
 *   person_down   they have stayed down and still for the threshold (ten seconds) — the
 *                 detection goes on through validate → confirm → alert → incident
 *   clip          the trimmed, annotated clip of the event, uploaded after the alert —
 *                 attached to the detection and the incident as the evidence
 *   events        what happened next: they got up (before confirmation: no incident),
 *                 more people went down (patients), somebody is with them
 *
 * What the camera SAW comes from the device; WHERE it is comes from ERSS's own camera
 * registry (cameras.js `place`) — a device never moves an incident, and never chooses its
 * kind or priority. Everything here is in memory, like the detections it drives: the
 * incident it creates is the record.
 */

import { createHash } from 'node:crypto';
import { nowIso, nowMs } from '../lib/clock.js';
import { logger } from '../lib/logger.js';
import { bus } from '../lib/bus.js';
import { pool, transaction } from '../lib/db.js';
import { conflict, notFound, validation } from '../lib/errors.js';
import { audit } from '../lib/audit.js';
import { ROLES } from '../lib/auth.js';
import * as fanout from '../realtime/fanout.js';
import * as incidents from '../repos/incidents.js';
import * as fleet from '../repos/fleet.js';
import * as detection from '../engines/detection.js';
import * as evidence from './evidence.js';
import * as incidentsSvc from './incidents.js';
import * as dispatch from './dispatch.js';
import * as alerts from './alerts.js';
import { auditActor } from './actor.js';
import { cameraOfDevice } from './edge.js';
import { demoOf, demoRow, kinematicsRows, privacyRow, ruledOutFor } from './edgeReasoning.js';
import { GITEX } from '../data/reference/gitex.js';
import { env } from '../config/env.js';
import * as liveSim from '../sim/live.js';

/** eventId → what ERSS knows about that event. Bounded: an event older than this is long over. */
const events = new Map();
const EVENTS_MAX = 200;

const PHASE_RANK = { fall: 1, person_down: 2 };
export const SNAPSHOT_MAX_BYTES = 200 * 1024;
export const CLIP_MAX_BYTES = 25 * 1024 * 1024;

const STAGE_MS = { sensor: 800, validate: 1500, confirm: 1500, alert: 900 };

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const secs = (n) => `${Number(n ?? 0).toFixed(1)} s`;

function remember(rec) {
  events.set(rec.eventId, rec);
  if (events.size > EVENTS_MAX) events.delete(events.keys().next().value);
}

const clock = (iso) => new Date(iso).toLocaleTimeString('en-GB', { timeZone: 'Asia/Dubai', hour: '2-digit', minute: '2-digit', second: '2-digit' });

/**
 * What kind of report this is. `test`: the operator pressed "Send test alert" on the device —
 * a rehearsal, labelled as one everywhere, but run in full (the room wants to see the
 * ambulance go). `late`: the alert waited on the device longer than EDGE_LATE_AFTER_SEC
 * because the device was offline — measured on the DEVICE's own clock as time in its outbox
 * (`delivery.queuedSec`), so a laptop clock that is a few minutes wrong does not matter.
 */
function flagsOf(body, rec) {
  const queuedSec = Math.max(0, Number(body.delivery?.queuedSec ?? 0));
  return {
    test: Boolean(body.test) || Boolean(rec?.test),
    late: queuedSec > env.edge.lateAfterSec || Boolean(rec?.late),
    queuedSec,
    // v0.4 `demo.on`: a fall played on a screen in front of the camera. Run in full like a
    // test (the room wants to see the ambulance), labelled DEMO MODE wherever a person reads it.
    demo: demoOf(body) ?? rec?.demo ?? null,
  };
}

// ── What the detection is made of ─────────────────────────────────────────────

function evidenceRows(body, cam, f = {}) {
  const people = body.people ?? {};
  const down = people.down ?? 1;
  // The descent time has its own row (with why it matters) — see edgeReasoning.js.
  const motion = kinematicsRows(body);
  const descent = body.posture?.descentMs != null && !motion.some((r) => r.label === 'Descent time')
    ? `${(body.posture.descentMs / 1000).toFixed(1)} s` : null;
  const within = people.within2m;
  const demo = demoRow(f.demo);
  const privacy = privacyRow(body);
  return [
    ...(demo ? [demo] : []),
    ...(f.test ? [{ label: 'Test alert', value: 'Sent from the device\'s console — a rehearsal, not a real fall', anomalous: false }] : []),
    ...(f.late ? [{
      label: 'Late report',
      value: `Seen ${clock(body.detectedAt)}, received ${clock(nowIso())} — the device was offline ${Math.round(f.queuedSec / 60)} min`,
      anomalous: true,
    }] : []),
    { label: 'Source', value: `Edge AI on the stand camera · ${body.model?.name ?? 'pose model'} on the device`, anomalous: false },
    { label: 'Location', value: cam.place?.name ?? cam.name, anomalous: false },
    { label: 'People in view', value: String(people.inView ?? '—'), anomalous: false },
    { label: 'Posture', value: `${body.posture?.before ?? 'Standing'} → ${body.posture?.after ?? 'on the floor'}${descent ? ` in ${descent}` : ''}`, anomalous: true },
    ...motion,
    { label: 'People down', value: String(down), anomalous: true },
    { label: 'Movement since', value: `None for ${secs(body.stillSec)}`, anomalous: true, stage: 'still' },
    ...(within != null ? [{
      label: 'People within 2 m',
      value: within === 0 ? '0 — nobody attending' : `${within} — someone is with them`,
      anomalous: within === 0, stage: 'still',
    }] : []),
    { label: 'Calls received', value: '0', anomalous: false },
    ...(privacy ? [privacy] : []),
  ];
}

/** "DEMO MODE · " / "TEST · " / "Late report · " in front of what the room reads. */
const tagged = (text, f) => `${f.demo ? 'DEMO MODE · ' : ''}${f.test ? 'TEST · ' : ''}${f.late ? 'Late report · ' : ''}${text}`;

function verdictFor(body, f = {}) {
  const down = body.people?.down ?? 1;
  const threshold = body.rule?.stillThresholdSec ?? 10;
  return {
    label: tagged(down > 1 ? `${down} people down at ${GITEX.event} — not moving after a fall` : `Person down at ${GITEX.event} — not moving after a fall`, f),
    // A late report is still an alert, but not a live emergency: it interrupts the room as a
    // warning, and no ambulance goes automatically (the incident is held — see below).
    severity: f.late ? 'MEDIUM' : 'HIGH',
    confidence: Math.max(0, Math.min(1, body.confidence ?? 0.9)),
    // Answered from the measured movement when the device sends it (edgeReasoning.js).
    ruledOut: ruledOutFor(body, threshold),
  };
}

function corroborationFor(body, cam) {
  const people = body.people ?? {};
  return [
    { source: `Edge AI · ${cam.id}`, result: `Fall, then no movement for ${secs(body.stillSec)} — confidence ${Math.round((body.confidence ?? 0.9) * 100)}%` },
    { source: 'Pose tracking', result: `${plural(people.down ?? 1, 'person', 'people')} down of ${people.inView ?? '?'} in view` },
    { source: 'Event medical cover', result: `${GITEX.standby.map((s) => s.callsign).join(' and ')} on standby on Exhibition Boulevard` },
    { source: '998 call queue', result: 'No call about this from the venue' },
  ];
}

const detailFor = (body) => {
  const down = body.people?.down ?? 1;
  return `${down > 1 ? `${down} people` : 'Visitor'} down on the stand floor · not moving`;
};

function incidentFor(body, cam, f = {}) {
  const down = Math.max(1, body.people?.down ?? 1);
  return {
    kind: 'medical_general',
    priority: 'P1',
    patientsCount: down,
    chiefComplaint: tagged(`${down > 1 ? `${down} people` : 'A visitor'} fell on the exhibition floor and ${down > 1 ? 'have' : 'has'} not moved for ${Math.round(body.stillSec ?? 10)} s — seen by the stand camera, no call received`, f),
    accessNote: cam.place?.accessNote ?? null,
    lng: cam.place?.lng ?? cam.lng,
    lat: cam.place?.lat ?? cam.lat,
    detectedBy: cam.id,
  };
}

function edgeFor(body, rec) {
  return {
    deviceId: rec.deviceId,
    eventId: rec.eventId,
    cameraId: rec.cameraId,
    model: body.model ?? null,
    people: { inView: body.people?.inView ?? null, down: body.people?.down ?? 1, within2m: body.people?.within2m ?? null },
    persons: (body.persons ?? []).slice(0, 12),
    frame: body.frame ?? null,
    stillSec: body.stillSec ?? 0,
    thresholdSec: body.rule?.stillThresholdSec ?? 10,
    fallAt: body.fallAt,
    reportedLocation: body.location ?? null,
    snapshotUrl: rec.snapshot ? evidence.signedUrl('snapshots', rec.snapshot) : null,
    clip: rec.clip
      ? clipShape(rec.clip)
      : { status: body.clip?.willFollow ? 'pending' : 'none', url: null, startAt: body.clip?.startAt ?? null, endAt: body.clip?.endAt ?? null, bytes: null },
    recoveredAt: null,
    notes: rec.notes,
    test: Boolean(rec.test),
    late: rec.late ? { queuedSec: rec.queuedSec ?? null } : null,
    // v0.4
    kinematics: body.kinematics ?? null,
    demo: rec.demo ?? null,
    privacy: body.privacy ?? null,
    stopped: rec.stopped ?? null,
  };
}

const clipShape = (c) => ({
  status: 'received', quality: c.quality, url: evidence.signedUrl('clips', c.file),
  startAt: c.startAt, endAt: c.endAt, bytes: c.bytes, receivedAt: c.receivedAt,
});

async function saveSnapshot(rec, body, suffix) {
  const s = body.snapshot;
  if (!s?.dataBase64) return;
  const buf = Buffer.from(s.dataBase64, 'base64');
  if (buf.length > SNAPSHOT_MAX_BYTES) throw validation({ snapshot: [`At most ${SNAPSHOT_MAX_BYTES / 1024} KB once decoded`] });
  if (buf[0] !== 0xff || buf[1] !== 0xd8) throw validation({ snapshot: ['Not a JPEG'] });
  const saved = await evidence.save('snapshots', evidence.fileNameFor(rec.eventId, suffix), buf);
  rec.snapshot = saved.file;
}

// ── The phases ───────────────────────────────────────────────────────────────

/**
 * A detection report — `fall` or `person_down`. Returns { status, body } for the route:
 * 202 the first time a phase is seen, 200 (duplicate) for a retry or a phase already passed.
 */
export async function report(deviceId, body) {
  const cam = cameraOfDevice(deviceId, body.cameraId);
  if (!cam) throw Object.assign(new Error('camera'), { forbiddenCamera: true });
  if (body.deviceId && body.deviceId !== deviceId) throw validation({ deviceId: ['Does not match the API key'] });

  const existing = events.get(body.eventId);
  if (existing && existing.deviceId !== deviceId) throw validation({ eventId: ['Already used by another device'] });
  if (existing && (existing.status === 'cancelled' || PHASE_RANK[body.phase] <= PHASE_RANK[existing.phase])) {
    return { status: 200, body: { ...statusShape(existing), duplicate: true } };
  }

  if (!existing) {
    const f = flagsOf(body);
    const rec = {
      eventId: body.eventId, deviceId, cameraId: cam.id, detectionId: null,
      phase: body.phase, status: 'holding', createdAt: nowIso(),
      snapshot: null, clip: null, notes: [], pendingTimeline: [],
      test: f.test, late: f.late, queuedSec: f.queuedSec, demo: f.demo,
      // The clip the alert announced: its start is the fall marker's origin if the upload
      // comes without X-Clip-Start.
      clipPlan: body.clip ?? null,
    };
    await saveSnapshot(rec, body, body.phase === 'fall' ? '-fall' : '-down');
    remember(rec);

    const stillSec = Math.max(0, Number(body.stillSec) || 0);
    const spec = {
      type: 'person_down_event',
      cameraIds: [cam.id],
      place: { name: cam.place?.name ?? cam.name, lng: cam.place?.lng ?? cam.lng, lat: cam.place?.lat ?? cam.lat, detail: detailFor(body) },
      evidence: evidenceRows(body, cam, f),
      corroboration: corroborationFor(body, cam),
      verdict: verdictFor(body, f),
      hold: { stillSec: body.rule?.stillThresholdSec ?? 10, external: true },
      stageMs: STAGE_MS,
      // A late `fall`: its stillness is long over — count from the queue time, not from now.
      stillSince: new Date(nowMs() - (stillSec + (f.late ? f.queuedSec : 0)) * 1000).toISOString(),
      edge: edgeFor(body, rec),
      incident: incidentFor(body, cam, f),
    };
    const d = await detection.run(spec);
    rec.detectionId = d.id;
    logger.info({ eventId: rec.eventId, detection: d.id, phase: body.phase, people: body.people, test: f.test, late: f.late },
      '[ingest] detection started by an edge device');
    if (body.phase === 'person_down') confirm(rec, body, cam);
    return { status: 202, body: statusShape(rec) };
  }

  // A `fall` already holding, now confirmed.
  await saveSnapshot(existing, body, '-down');
  confirm(existing, body, cam);
  return { status: 202, body: statusShape(existing) };
}

function confirm(rec, body, cam) {
  const f = flagsOf(body, rec);
  rec.phase = 'person_down';
  rec.status = 'confirmed';
  rec.late = f.late;
  rec.demo = f.demo;
  rec.queuedSec = Math.max(rec.queuedSec ?? 0, f.queuedSec);
  if (body.clip) rec.clipPlan = { ...(rec.clipPlan ?? {}), ...body.clip };
  detection.release(rec.detectionId, (d, spec) => {
    const edge = edgeFor(body, rec);
    d.edge = { ...edge, clip: d.edge?.clip?.status === 'received' ? d.edge.clip : edge.clip };
    d.evidence = evidenceRows(body, cam, f);
    d.corroboration = corroborationFor(body, cam);
    d.verdict = verdictFor(body, f);
    d.place = { ...d.place, detail: detailFor(body) };
    if (spec) spec.incident = incidentFor(body, cam, f);
  });
  logger.info({ eventId: rec.eventId, detection: rec.detectionId, stillSec: body.stillSec, late: f.late }, '[ingest] person down confirmed by the device');
}

/**
 * The event a device is talking about — in memory, or (ERSS restarted since the alert: the
 * in-memory record is gone) found again through the incident it raised, whose timeline keeps
 * the device's eventId (the `note` row written when the incident was created, below).
 */
async function eventOf(deviceId, eventId) {
  const rec = events.get(eventId);
  if (rec) return rec.deviceId === deviceId ? rec : null;
  const { rows } = await pool.query(
    `SELECT i.ref FROM incident_timeline t JOIN incidents i ON i.id = t.incident_id
      WHERE t.stage = 'note' AND t.detail->>'eventId' = $1 AND t.detail->>'deviceId' = $2
      ORDER BY t.ts DESC LIMIT 1`,
    [eventId, deviceId],
  );
  if (!rows[0]) return null;
  const restored = {
    eventId, deviceId, cameraId: null, detectionId: null, phase: 'person_down', status: 'confirmed',
    createdAt: nowIso(), snapshot: null, clip: null, notes: [], pendingTimeline: [],
    incidentRef: rows[0].ref, restored: true,
  };
  remember(restored);
  logger.info({ eventId, incidentRef: rows[0].ref }, '[ingest] event found again through its incident (ERSS restarted since the alert)');
  return restored;
}

const incidentOf = (rec) => (rec.detectionId ? detection.get(rec.detectionId)?.incidentRef : null) ?? rec.incidentRef ?? null;

/**
 * The evidence clip. Returns { status, body }; 404 until the alert it belongs to arrived.
 * `quality`: a device on a slow link sends a small `quick` clip first and the `full` one
 * after; the full one replaces the quick one, never the other way round.
 */
export async function clip(deviceId, eventId, buffer, { start, end, sha256, quality = 'full' }) {
  const rec = await eventOf(deviceId, eventId);
  if (!rec) throw notFound('Event');
  if (!buffer?.length) throw validation({ body: ['Empty clip'] });
  if (buffer.length > CLIP_MAX_BYTES) throw validation({ body: ['Larger than 25 MB'] });
  const hex = createHash('sha256').update(buffer).digest('hex');
  if (sha256 && sha256.toLowerCase() !== hex) throw validation({ 'X-Content-SHA256': ['Does not match the body'] });
  // MP4: an ISO-BMFF box, `ftyp` at byte 4.
  if (buffer.subarray(4, 8).toString('latin1') !== 'ftyp') throw validation({ body: ['Not an MP4 file'] });

  const q = quality === 'quick' ? 'quick' : 'full';
  if (rec.clip?.sha256 === hex || (q === 'quick' && rec.clip?.quality === 'full')) {
    return { status: 200, body: { eventId, clipUrl: evidence.signedUrl('clips', rec.clip.file), quality: rec.clip.quality, duplicate: true } };
  }

  // A different file per quality: the console may have the quick one cached under its URL.
  const saved = await evidence.save('clips', evidence.fileNameFor(eventId, q === 'quick' ? '-quick' : ''), buffer);
  rec.clip = {
    file: saved.file, sha256: hex, bytes: saved.bytes,
    // The console puts the fall marker on the scrubber from these (fallAt − startAt).
    startAt: start ?? rec.clipPlan?.startAt ?? null, endAt: end ?? rec.clipPlan?.endAt ?? null,
    receivedAt: nowIso(), quality: q,
  };
  if (rec.detectionId) detection.update(rec.detectionId, (x) => { x.edge = { ...(x.edge ?? {}), clip: clipShape(rec.clip) }; });
  const lengthSec = rec.clip.startAt && rec.clip.endAt ? Math.round((Date.parse(rec.clip.endAt) - Date.parse(rec.clip.startAt)) / 1000) : null;
  await timeline(rec, incidentOf(rec), 'evidence',
    q === 'quick'
      ? `Quick clip from the stand camera${lengthSec ? ` — ${lengthSec} s` : ''} · ${Math.round(saved.bytes / 1e3)} KB, low resolution — the full clip follows (slow link at the venue)`
      : `Evidence clip from the stand camera${lengthSec ? ` — ${lengthSec} s` : ''} · ${(saved.bytes / 1e6).toFixed(1)} MB, sent by the edge device`,
    { eventId, cameraId: rec.cameraId, bytes: saved.bytes, sha256: hex, quality: q, clipFile: saved.file });
  logger.info({ eventId, bytes: saved.bytes, quality: q, restored: Boolean(rec.restored) }, '[ingest] evidence clip stored');
  return { status: 201, body: { eventId, clipUrl: evidence.signedUrl('clips', saved.file), quality: q } };
}

/** What happened after: got up, more people down, someone with them, withdrawn. */
export async function event(deviceId, eventId, body) {
  const rec = await eventOf(deviceId, eventId);
  if (!rec) throw notFound('Event');
  const d = detection.get(rec.detectionId);
  const at = body.at ?? nowIso();
  const note = (text) => { rec.notes = [...rec.notes, { at, type: body.type, text }].slice(-12); };

  if ((body.type === 'person_recovered' || body.type === 'withdrawn') && rec.status === 'holding') {
    rec.status = 'cancelled';
    tally[body.type === 'withdrawn' ? 'withdrawn' : 'gotUp'] += 1;
    note(body.type === 'withdrawn' ? 'Withdrawn by the device' : 'Got up before the stillness threshold — no incident');
    detection.cancel(rec.detectionId, body.type === 'withdrawn' ? 'Withdrawn by the device' : 'The person got up — no incident raised');
    detection.update(rec.detectionId, (x) => { x.edge = { ...(x.edge ?? {}), recoveredAt: at, notes: rec.notes }; });
    return statusShape(rec);
  }

  // Withdrawn AFTER the device confirmed it: the device now believes it was a false alarm.
  // Stand the response down the way an operator's "Stop alert" does (stopAlert, below).
  if (body.type === 'withdrawn' && rec.status === 'confirmed') {
    note(body.note ? `Withdrawn by the device — ${body.note}` : 'Withdrawn by the device');
    try {
      await stopAlert(
        { detectionId: rec.detectionId ?? undefined, incidentRef: incidentOf(rec) ?? undefined },
        'device_withdrawn', edgeActor(deviceId), { note: body.note ?? null },
      );
    } catch (err) {
      // Already closed, or a crew is taking someone to hospital: the device's word goes on the
      // timeline and a person decides.
      logger.warn({ err: err.message, eventId }, '[ingest] withdrawn after confirmation — response not stood down');
      await timeline(rec, incidentOf(rec), 'edge', `Stand camera: the device withdrew the alert — ${err.message}`, { eventId, type: body.type });
    }
    return statusShape(rec);
  }

  if (body.type === 'people_down_changed' && Number.isInteger(body.peopleDown)) {
    const n = body.peopleDown;
    note(`${plural(n, 'person', 'people')} down`);
    detection.update(rec.detectionId, (x, spec) => {
      x.edge = { ...(x.edge ?? {}), people: { ...(x.edge?.people ?? {}), down: n }, notes: rec.notes };
      x.evidence = x.evidence.map((e) => (e.label === 'People down' ? { ...e, value: String(n) } : e));
      // Not created yet: the incident is created with the new count.
      if (spec?.incident && !x.incidentRef) spec.incident.patientsCount = Math.max(spec.incident.patientsCount ?? 1, n);
    });
    if (incidentOf(rec)) await raisePatients(incidentOf(rec), n, rec);
    return statusShape(rec);
  }

  const text = {
    person_recovered: 'The person moved and got up',
    person_moved: 'The person is moving',
    attended: 'Somebody is with the person now',
    withdrawn: 'The device withdrew the alert',
  }[body.type] ?? body.type;
  note(body.note ? `${text} — ${body.note}` : text);
  detection.update(rec.detectionId, (x) => {
    x.edge = { ...(x.edge ?? {}), notes: rec.notes, ...(body.type === 'person_recovered' ? { recoveredAt: at } : {}) };
  });
  await timeline(rec, incidentOf(rec), 'edge', `Stand camera: ${text.toLowerCase()}${body.note ? ` — ${body.note}` : ''}`, { eventId, type: body.type });
  return statusShape(rec);
}

/** More patients than the incident was created for: raise the count, say why. Never lowers it. */
async function raisePatients(ref, n, rec) {
  try {
    const out = await transaction(async (c) => {
      const inc = await incidents.incidentRow(c, ref, { forUpdate: true });
      if (!inc || inc.state === 'closed' || n <= (inc.patients_count ?? 1)) return null;
      await incidents.updateIncident(c, inc.id, { patients_count: n });
      return incidents.insertTimeline(c, inc.id, {
        ts: nowIso(), stage: 'updated',
        label: `Patients ${inc.patients_count ?? 1} → ${n} — the stand camera sees ${n} people down`,
        actorKind: 'system', actorId: 'EDGE-AI', detail: { eventId: rec.eventId, changes: [{ field: 'patients_count', from: inc.patients_count, to: n }] },
      });
    });
    if (!out) return;
    fanout.incidentTimeline(ref, out);
    fanout.incidentUpdate(await incidents.incidentSummary(pool, ref));
  } catch (err) {
    logger.warn({ err: err.message, ref }, '[ingest] patient count not raised');
  }
}

/**
 * A line on the incident's timeline — or, before the incident exists (the clip can overtake
 * stage 5), kept and written the moment it does.
 */
async function timeline(rec, ref, stage, label, detail) {
  if (!ref) { rec.pendingTimeline.push({ stage, label, detail }); return; }
  try {
    const row = await transaction(async (c) => {
      const inc = await incidents.incidentRow(c, ref);
      if (!inc) return null;
      return incidents.insertTimeline(c, inc.id, { ts: nowIso(), stage, label, actorKind: 'system', actorId: 'EDGE-AI', detail });
    });
    if (row) fanout.incidentTimeline(ref, row);
  } catch (err) {
    logger.warn({ err: err.message, ref }, '[ingest] timeline row not written');
  }
}

bus.on('detection:incident', ({ detectionId, incidentRef }) => {
  for (const rec of events.values()) {
    if (rec.detectionId !== detectionId || !incidentRef) continue;
    rec.incidentRef = incidentRef;
    void onIncident(rec, incidentRef).catch((err) => logger.warn({ err: err.message, incidentRef }, '[ingest] incident follow-up failed'));
  }
});

/**
 * The incident exists. Three things: write the device's eventId into its timeline (a quiet
 * `note` row — how a clip or a status question finds this incident again after ERSS has
 * restarted and forgotten the event), write anything that arrived before it existed, and —
 * for a LATE report — take it away from the automatic dispatch: a fall the device saw minutes
 * ago while offline is shown and recorded, and a person decides whether to send anyone.
 */
async function onIncident(rec, incidentRef) {
  await timeline(rec, incidentRef, 'note', `Raised by edge device ${rec.deviceId} · event ${rec.eventId}${rec.demo ? ' · DEMO MODE' : ''}`,
    { eventId: rec.eventId, deviceId: rec.deviceId, cameraId: rec.cameraId, test: Boolean(rec.test), late: Boolean(rec.late), demo: Boolean(rec.demo) });
  for (const p of rec.pendingTimeline.splice(0)) await timeline(rec, incidentRef, p.stage, p.label, p.detail);
  // Stopped in the instant the incident was being created: stop the incident too.
  if (rec.stopped && !rec.stopped.incidentRef && rec.stopActor) {
    await stopAlert({ incidentRef }, rec.stopped.reason, rec.stopActor, { note: rec.stopped.note ?? null })
      .catch((err) => logger.warn({ err: err.message, incidentRef }, '[ingest] late stop of a just-created incident failed'));
    return;
  }
  if (rec.late) {
    const min = Math.round((rec.queuedSec ?? 0) / 60);
    liveSim.hold(incidentRef, `Late report — the edge device was offline and sent this ${min} min after it saw the fall. The AI will not send an ambulance for it automatically: a person decides.`);
    await timeline(rec, incidentRef, 'updated', `Late report (${min} min) — automatic dispatch held; a dispatcher decides`, { eventId: rec.eventId, queuedSec: rec.queuedSec });
  }
}

// ── Stop alert — not a real incident ─────────────────────────────────────────

/** The reasons an operator picks from (the console's chips). */
export const STOP_REASONS = ['person_fine', 'not_a_fall', 'demo_or_test', 'duplicate'];
const REASON_TEXT = {
  person_fine: 'Person is fine',
  not_a_fall: 'Not a fall',
  demo_or_test: 'Demo or test',
  duplicate: 'Duplicate',
  device_withdrawn: 'Withdrawn by the edge device',
};

/** Since ERSS started: detections that ended before an incident (the model card's counters). */
const tally = { stoppedBeforeIncident: 0, gotUp: 0, withdrawn: 0, since: nowIso() };

/** The device itself, acting through its `withdrawn` event. */
const edgeActor = (deviceId) => Object.freeze({
  id: null, ref: 'EDGE-AI', name: `Edge device ${deviceId}`, role: 'system', kind: 'system', edge: true,
  agencyCode: 'DCAS', agencyId: null, unitId: null, zoneScope: [],
});

const roleOf = (actor) => (actor.edge ? 'Edge device' : ROLES[actor.role]?.label ?? actor.role);

/** The in-memory event behind a detection or an incident, if ERSS still has it. */
function recOf({ detectionId, incidentRef }) {
  for (const rec of events.values()) {
    if (detectionId && rec.detectionId === detectionId) return rec;
    if (incidentRef && incidentOf(rec) === incidentRef) return rec;
  }
  return null;
}

/**
 * Stop an edge alert that is not a real incident.
 *
 *   still a detection   (holding, or validating/confirming) → the detection ends, no incident
 *   an incident         → a timeline row (who, role, when, why), any crew already with the
 *                         "patient" cleared, then services/incidents.close as `false_alarm`
 *                         (`duplicate` for a duplicate), which stands down every ambulance
 *                         still on its way — the same path as the console's own close
 *
 * Both write an alert-feed entry and the audit log. `actor` is a console user (routes:
 * incident.close) or the device itself (`withdrawn` after confirmation).
 */
export async function stopAlert({ detectionId, incidentRef }, reasonKey, actor, { note = null } = {}) {
  const reason = REASON_TEXT[reasonKey];
  if (!reason) throw validation({ reason: [`One of: ${STOP_REASONS.join(', ')}`] });
  const d = (detectionId ? detection.get(detectionId) : null) ?? (incidentRef ? detection.forIncident(incidentRef) : null);
  if (!d && !incidentRef) throw notFound('Detection');
  const rec = recOf({ detectionId: d?.id ?? detectionId, incidentRef: incidentRef ?? d?.incidentRef });
  const at = nowIso();
  const by = { name: actor.edge ? 'Edge device' : actor.name, role: roleOf(actor), ref: actor.ref, edge: Boolean(actor.edge) };
  const who = actor.edge ? 'Stopped from the edge device' : `Stopped by ${by.name} (${by.role})`;
  const place = d?.place?.name ?? 'the stand camera';
  let ref = incidentRef ?? d?.incidentRef ?? (rec ? incidentOf(rec) : null);

  const mark = (incRef) => {
    const stopped = { at, reason: reasonKey, reasonText: reason, by, note, incidentRef: incRef ?? null };
    if (rec) { rec.status = 'stopped'; rec.stopped = stopped; rec.stopActor = actor; }
    if (d) {
      detection.update(d.id, (x) => { x.edge = x.edge ? { ...x.edge, stopped } : x.edge; x.stopped = stopped; });
      if (d.alertId) alerts.acknowledge(d.alertId);
    }
    return stopped;
  };

  // ── Before the incident: end the detection ──
  if (!ref) {
    if (d.cancelled || d.stopped) throw conflict('This alert has already ended');
    if (detection.cancel(d.id, `${who} — ${reason}`)) {
      mark(null);
      tally.stoppedBeforeIncident += 1;
      alerts.raise({
        key: `edge-stop:${d.id}`, level: 'info', category: 'detection', popup: false,
        title: `Alert stopped — not a real incident · ${place}`,
        body: `${reason} · ${who} · no incident was opened`,
        actions: [{ kind: 'openDetection', label: 'Open detection', payload: { detectionId: d.id } }],
      });
      await audit({ action: 'edge.stop', entity: 'detection', entityId: d.id, actor: auditActor(actor), payload: { reason: reasonKey, eventId: rec?.eventId ?? null, note } });
      logger.info({ detection: d.id, reason: reasonKey, by: actor.ref }, '[ingest] edge alert stopped before an incident');
      return { status: 'cancelled', detectionId: d.id, incidentRef: null, reason: reasonKey };
    }
    ref = d.incidentRef; // the incident landed in between
    if (!ref) throw conflict('This alert has already ended');
  }

  // ── An incident: record the stop, clear any crew with the "patient", close it ──
  const inc = await dispatch.loadIncident(ref, actor);
  if (inc.source !== 'sensor') throw validation({ incident: ['Only an incident raised by a camera can be stopped here'] });
  if (inc.state === 'closed') throw conflict(`${ref} is already closed`);
  const assignments = await fleet.assignmentsForIncident(pool, inc.id);
  const transporting = assignments.filter((a) => a.state === 'transporting');
  if (transporting.length) {
    throw conflict(`${transporting.map((a) => a.unit_ref).join(', ')} is taking a patient to hospital — this cannot be stopped as a false alarm`);
  }

  const label = actor.edge
    ? `Stopped from the edge device — ${note ?? 'the device withdrew the alert as a false alarm'}. Ambulance stood down`
    : `Alert stopped — not a real incident: ${reason} · ${by.name} (${by.role})`;
  const row = await transaction((c) => incidents.insertTimeline(c, inc.id, {
    ts: at, stage: 'edge_stopped', label,
    actorKind: actor.kind, actorId: actor.ref, agencyCode: actor.agencyCode ?? null,
    detail: { reason: reasonKey, reasonText: reason, by: by.name, role: by.role, at, note, eventId: rec?.eventId ?? null, detectionId: d?.id ?? null },
  }));
  fanout.incidentTimeline(ref, row);

  // A false alarm has no patient: a crew already there is cleared, back in service.
  for (const a of assignments.filter((x) => ['onscene', 'resolved_on_scene', 'at_hospital'].includes(x.state))) {
    await dispatch.transition(a.ref, 'clear', {}, actor);
  }
  const summary = await incidentsSvc.close(ref, { outcome: reasonKey === 'duplicate' ? 'duplicate' : 'false_alarm' }, actor);
  mark(ref);

  const stoodDown = assignments.filter((a) => ['offered', 'acknowledged', 'enroute', 'onscene', 'resolved_on_scene', 'at_hospital'].includes(a.state)).map((a) => a.callsign ?? a.unit_ref);
  alerts.raise({
    key: `edge-stop:${ref}`, level: 'info', category: 'detection', incidentRef: ref, popup: false,
    title: `Alert stopped — not a real incident · ${ref}`,
    body: `${reason} · ${who}${stoodDown.length ? ` · ${stoodDown.join(', ')} stood down` : ''}`,
    actions: [{ kind: 'open_incident', label: 'Open incident', payload: { incidentRef: ref } }],
  });
  await audit({ action: 'edge.stop', entity: 'incident', entityId: ref, actor: auditActor(actor), payload: { reason: reasonKey, eventId: rec?.eventId ?? null, detectionId: d?.id ?? null, stoodDown, note } });
  logger.info({ incidentRef: ref, reason: reasonKey, by: actor.ref, stoodDown }, '[ingest] edge incident stopped — not a real incident');
  return { status: 'stopped', detectionId: d?.id ?? null, incidentRef: ref, reason: reasonKey, stoodDown, incident: summary };
}

/** "Was this a real fall?" — the operator's answer, on the incident's timeline. */
export async function feedback(ref, real, actor) {
  const inc = await dispatch.loadIncident(ref, actor);
  if (inc.source !== 'sensor') throw validation({ incident: ['Only an incident raised by a camera takes this feedback'] });
  const row = await transaction((c) => incidents.insertTimeline(c, inc.id, {
    ts: nowIso(), stage: 'edge_feedback',
    label: `Feedback for the edge AI: ${real ? 'a real fall' : 'not a real fall'} · ${actor.name} (${roleOf(actor)})`,
    actorKind: actor.kind, actorId: actor.ref, agencyCode: actor.agencyCode ?? null,
    detail: { real, by: actor.name, role: roleOf(actor) },
  }));
  fanout.incidentTimeline(ref, row);
  return { incidentRef: ref, real };
}

/**
 * The "Improve the model" card: what the operators' decisions say about the device's alerts.
 * Raised and stopped come from the incident timelines (they survive a restart); what ended
 * before an incident is counted in memory since ERSS started.
 */
export async function modelFeedback() {
  const { rows: [r] } = await pool.query(
    `SELECT COUNT(DISTINCT incident_id) FILTER (WHERE stage = 'note' AND detail ? 'eventId' AND detail ? 'deviceId')::int AS raised,
            COUNT(DISTINCT incident_id) FILTER (WHERE stage = 'note' AND detail ? 'eventId' AND (detail->>'demo' = 'true' OR detail->>'test' = 'true'))::int AS rehearsals,
            COUNT(DISTINCT incident_id) FILTER (WHERE stage = 'edge_stopped')::int AS stopped,
            MIN(ts) FILTER (WHERE stage = 'note' AND detail ? 'eventId') AS since
       FROM incident_timeline WHERE stage IN ('note', 'edge_stopped')`,
  );
  const { rows: fb } = await pool.query(
    `SELECT real, COUNT(*)::int AS n FROM (
        SELECT DISTINCT ON (incident_id) (detail->>'real')::boolean AS real
          FROM incident_timeline WHERE stage = 'edge_feedback' ORDER BY incident_id, ts DESC) x
      GROUP BY real`,
  );
  const raised = r?.raised ?? 0;
  const stopped = r?.stopped ?? 0;
  return {
    since: r?.since ? new Date(r.since).toISOString() : null,
    raised,
    confirmed: Math.max(0, raised - stopped),
    stopped,
    rehearsals: r?.rehearsals ?? 0,
    feedback: { real: fb.find((x) => x.real === true)?.n ?? 0, notReal: fb.find((x) => x.real === false)?.n ?? 0 },
    beforeIncident: { since: tally.since, stopped: tally.stoppedBeforeIncident, gotUp: tally.gotUp, withdrawn: tally.withdrawn },
  };
}

// ── Status ───────────────────────────────────────────────────────────────────

function statusShape(rec) {
  const d = rec.detectionId ? detection.get(rec.detectionId) : null;
  return {
    eventId: rec.eventId,
    detectionId: rec.detectionId,
    stage: d?.stage ?? (rec.restored ? 'incident' : null),
    status: d?.cancelled ? 'cancelled' : rec.status,
    incidentRef: d?.incidentRef ?? rec.incidentRef ?? null,
    clip: { received: Boolean(rec.clip), quality: rec.clip?.quality ?? null },
    late: Boolean(rec.late),
    test: Boolean(rec.test),
  };
}

/** For the device's own screen: the incident it raised and the ambulance on the way. */
export async function status(deviceId, eventId) {
  const rec = await eventOf(deviceId, eventId);
  if (!rec) throw notFound('Event');
  const out = { ...statusShape(rec), response: null };
  if (out.incidentRef) {
    const { rows } = await pool.query(
      `SELECT u.callsign, a.state, a.eta_predicted_at
         FROM assignments a JOIN units u ON u.id = a.unit_id JOIN incidents i ON i.id = a.incident_id
        WHERE i.ref = $1 ORDER BY a.offered_at DESC LIMIT 1`,
      [out.incidentRef],
    );
    const r = rows[0];
    if (r) {
      const eta = r.eta_predicted_at ? Math.round((new Date(r.eta_predicted_at).getTime() - nowMs()) / 1000) : null;
      out.response = { unit: r.callsign, state: r.state, etaSec: eta != null && eta > 0 ? eta : null };
    }
  }
  return out;
}
