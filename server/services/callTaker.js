/**
 * The AI call-taker — a 999 call comes into the call centre and the AI answers it.
 *
 * "We respond before the call comes" has a second half the room always asks about: and when
 * the call DOES come? This is what the platform does, from the first ring to the ambulance
 * on the road. One pipeline, two outcomes, decided by the call itself:
 *
 *   ANSWER   the AI picks up and takes the caller's location from the handset
 *   CHECK    it looks for an incident already open around that point and time
 *              found     LINKED — the same emergency a camera (or an earlier caller)
 *                        already raised. No second incident, no second ambulance; the
 *                        room is told at once ("same incident, second report"); what the
 *                        caller adds is checked against the priority already set
 *              none      NEW — it is a fresh emergency, so the AI works it as a call-taker
 *   ASK      the questions that decide the priority: awake? breathing? trapped? bleeding?
 *   DECIDE   NEW only — engines/callTriage.js turns the answers into a priority, with every
 *            rule that fired; the incident is opened with that priority
 *   DISPATCH NEW only — through the ordinary path: services/incidents.create → the AI
 *            dispatch engine ranks the ambulances and sends the best one. The caller is told
 *            which one and how far, read from the live dispatch — never a script's guess
 *   COACH    what to do (and not do) until the crew arrives — CPR with a count for a
 *            collapse, "hazards on, stand back, keep clear of the fuel" for a crash
 *   RECORD   the transcript, what the AI understood and how it decided stay on the
 *            incident (timeline → AI log → report); what a caller adds feeds the forecast
 *            (services/foresight.js)
 *
 * STIMULUS ONLY (docs/10 rule 1): the caller's words, where the handset was and when it rang
 * come from sim/scripts/callScripts.js. Everything the AI decides or says about the response
 * is computed here from the engines and the live dispatch. There is no telephony in this
 * build: the call, the handset location and the voice are SIMULATED, and every record says so.
 */

import { pool, one } from '../lib/db.js';
import { bus } from '../lib/bus.js';
import { logger } from '../lib/logger.js';
import { nowIso } from '../lib/clock.js';
import { AppError, notFound } from '../lib/errors.js';
import * as incidents from '../repos/incidents.js';
import * as fanout from '../realtime/fanout.js';
import { linkReports, RULES as LINK_RULES } from '../engines/secondReport.js';
import { collectFacts, factRows, triageCall, moreUrgent } from '../engines/callTriage.js';
import * as detection from '../engines/detection.js';
import { scriptFor, CALL_SCRIPTS } from '../sim/scripts/callScripts.js';
import { raise, kindLabel } from './alerts.js';
import * as decisions from './decisions.js';
import * as incidentsSvc from './incidents.js';

const AI_CALL = Object.freeze({
  id: null, ref: 'AI-CALL', name: 'AI call-taker', role: 'system', kind: 'system',
  agencyCode: 'DCAS', agencyId: null, unitId: null, zoneScope: [],
});

/** incidentRef → calls, oldest first; a call that has no incident yet is under its own id. */
const calls = new Map();
const timers = new Set();
let seq = 0;

/**
 * Every ended call, newest first — the Call centre's call log. Kept across Restart PoC (the
 * incidents a call opened are removed by it; the record of how the AI handled the call is
 * what the log is for). Bounded, and gone on a server restart.
 */
const kept = [];
const KEEP = 100;
function keep(snapshot) {
  const i = kept.findIndex((c) => c.id === snapshot.id);
  if (i >= 0) kept.splice(i, 1);
  kept.unshift({ ...snapshot, keptAt: nowIso() });
  kept.length = Math.min(kept.length, KEEP);
}

bus.on('sim:reset', () => {
  for (const t of timers) clearTimeout(t);
  timers.clear();
  // A live call in the middle of a turn finishes it as ended (its short waits are not on
  // these timers); the next line from that phone is told the call is over.
  for (const c of [...calls.values()].flat()) { c.status = 'ended'; c.closing = true; }
  calls.clear();
});

const sleep = (ms) => new Promise((resolve) => {
  const t = setTimeout(() => { timers.delete(t); resolve(); }, ms);
  t.unref?.();
  timers.add(t);
});
/** A wait a reset does not cancel: a live caller's request always gets its answer. */
const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms).unref?.(); });

const mins = (sec) => Math.max(1, Math.round(sec / 60));
const clock = (sec) => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;

// ── What the console reads ───────────────────────────────────────────────────

const publicCall = (c) => ({
  id: c.id, incidentRef: c.incidentRef, channel: c.channel, status: c.status, mode: c.mode,
  startedAt: c.startedAt, endedAt: c.endedAt, durationSec: c.durationSec,
  caller: c.caller, link: c.link, triage: c.triage,
  transcript: c.transcript, facts: c.facts, handling: c.handling,
  // A live 998 call is a real person on a phone (services/liveCall.js): its words are real,
  // its place is the handset's (or the stand's, on the demonstration line), never a script.
  simulated: !c.live,
  live: Boolean(c.live),
  partial: c.partial ?? null,
  agent: c.agent ?? null,
});

const all = () => [...calls.values()].flat();

export function callById(id) {
  const c = all().find((x) => x.id === id);
  return c ? publicCall(c) : null;
}

/** Every call on an incident: the ones in memory (live or just ended), else the kept record. */
export async function callsFor(ref) {
  const live = calls.get(ref);
  if (live?.length) return live.map(publicCall);
  const { rows } = await pool.query(
    `SELECT t.detail FROM incident_timeline t JOIN incidents i ON i.id = t.incident_id
      WHERE i.ref = $1 AND t.stage = 'call_ended' ORDER BY t.ts, t.id`, [ref]);
  return rows.map((r) => r.detail?.call).filter(Boolean);
}

/**
 * The call log: live calls, the ended calls kept here, and any call recorded on an incident
 * still in the database (e.g. from before a server restart) — one row per call, newest first.
 */
export async function listCalls({ limit = 100 } = {}) {
  const byId = new Map();
  for (const c of all()) byId.set(c.id, publicCall(c));
  for (const c of kept) if (!byId.has(c.id)) byId.set(c.id, c);
  const { rows } = await pool.query(
    `SELECT t.detail FROM incident_timeline t WHERE t.stage = 'call_ended' ORDER BY t.ts DESC LIMIT $1`, [limit]);
  for (const r of rows) {
    const c = r.detail?.call;
    if (c?.id && !byId.has(c.id)) byId.set(c.id, c);
  }
  return [...byId.values()]
    .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))
    .slice(0, limit);
}

/** One ended call that is no longer in memory. */
export async function keptCall(id) {
  const hit = kept.find((c) => c.id === id);
  if (hit) return hit;
  const r = await pool.query(
    `SELECT t.detail FROM incident_timeline t WHERE t.stage = 'call_ended' AND t.detail->'call'->>'id' = $1 LIMIT 1`, [id]);
  return r.rows[0]?.detail?.call ?? null;
}

/** What callers have added so far, for the forecast: how many, and their facts combined. */
export function callSummary(ref) {
  const list = calls.get(ref) ?? [];
  if (!list.length) return { count: 0, facts: null, live: false };
  return { count: list.length, facts: collectFacts(list.flatMap((c) => c.turns)), live: list.some((c) => c.status === 'live') };
}

// ── Putting a call through ───────────────────────────────────────────────────

/** A point `m` metres from `at` along `bearingDeg`. */
function offset(at, m, bearingDeg) {
  const b = (bearingDeg * Math.PI) / 180;
  return {
    lng: at.lng + (m * Math.sin(b)) / (111_320 * Math.cos((at.lat * Math.PI) / 180)),
    lat: at.lat + (m * Math.cos(b)) / 110_540,
  };
}

/**
 * Ring the call centre. With `incidentRef` the caller is standing near that incident (a
 * witness to what a camera raised); without it the call is somewhere on its own, from the
 * script's location. Returns as soon as the call connects; the conversation carries on in
 * the background and the console follows it.
 */
export async function startCall({ incidentRef = null, script = null } = {}) {
  let near = null;
  if (incidentRef) {
    near = await incidents.incidentRow(pool, incidentRef);
    if (!near || near.is_resting) throw notFound('Incident');
    if (['closed', 'cancelled'].includes(near.state)) throw new AppError('conflict', 409, `${incidentRef} is already closed`);
    if ((calls.get(incidentRef) ?? []).some((c) => c.status === 'live')) throw new AppError('conflict', 409, 'A call is already in progress on this incident');
  }
  const s = script ?? (near ? scriptFor(near.kind) : CALL_SCRIPTS.collapse_bystander);
  const at = near ? offset({ lng: near.lng, lat: near.lat }, s.caller.offsetM ?? 30, s.caller.bearingDeg ?? 90) : s.location;
  if (!at) throw new AppError('conflict', 409, 'This call script has no handset location');

  // Unique across server restarts too: the call log also reads calls kept on old incidents.
  const id = `CALL-${Date.now().toString(36).slice(-4).toUpperCase()}${String(++seq).padStart(2, '0')}`;
  const call = {
    id, incidentRef: null, channel: '999', status: 'live', mode: null,
    startedAt: nowIso(), endedAt: null, durationSec: null,
    caller: {
      number: s.caller.number, language: s.caller.language,
      location: { lng: at.lng, lat: at.lat, name: s.location?.name ?? null, distanceM: null, method: 'Handset location (AML) — simulated' },
    },
    link: null, triage: null, transcript: [], facts: null, handling: [], turns: [],
  };
  calls.set(id, [call]);
  say(call, 'system', `Incoming 999 call · ${call.caller.number}`);
  void converse(call, s, near).catch((err) => {
    logger.warn({ err: err.message, call: id }, '[call-taker] call failed');
    say(call, 'system', 'The call dropped.');
    call.status = 'ended';
    call.endedAt = nowIso();
  });
  return publicCall(call);
}

/** Put a call through some seconds from now — the demonstration's "someone phoned it in". */
export function scheduleCall(afterSec, opts) {
  const t = setTimeout(() => {
    timers.delete(t);
    startCall(opts).catch((err) => logger.warn({ err: err.message }, '[call-taker] scheduled call not placed'));
  }, afterSec * 1000);
  t.unref?.();
  timers.add(t);
}

/** The call now belongs to an incident: file it there, so the incident's panel can show it. */
function attach(call, ref) {
  calls.delete(call.incidentRef ?? call.id);
  call.incidentRef = ref;
  calls.set(ref, [...(calls.get(ref) ?? []), call]);
}

// ── The conversation ─────────────────────────────────────────────────────────

function say(call, speaker, text, { tags = [], gives = null } = {}) {
  const row = { id: `${call.id}:${call.transcript.length + 1}`, ts: nowIso(), speaker, text, tags };
  call.transcript.push(row);
  if (gives) call.turns.push({ gives });
  if (speaker === 'caller') call.facts = factRows(collectFacts(call.turns));
  fanout.callUpdate(publicCall(call));
  return row;
}

/** What the live dispatch says right now, for the AI to tell the caller. */
async function response(ref) {
  const tr = ref ? await decisions.trace(ref, null).catch(() => null) : null;
  const a = tr?.assignment ?? null;
  if (a) {
    const etaSec = a.live?.etaSec ?? (a.etaPredictedAt ? Math.round((Date.parse(a.etaPredictedAt) - Date.now()) / 1000) : null);
    return { unit: a.callsign, unitRef: a.unitRef, unitKind: a.unitKind, state: a.state, etaSec: etaSec != null ? Math.max(0, etaSec) : null, hospital: a.hospital?.name ?? null };
  }
  return { unit: null, unitRef: null, unitKind: null, state: tr?.pending ? 'pending' : 'none', etaSec: null };
}

/** Hold the line until the dispatch engine has named an ambulance (or a limit passes). */
async function waitForUnit(ref, maxMs, { live = false } = {}) {
  const until = Date.now() + maxMs;
  let r = await response(ref);
  while (!r.unit && Date.now() < until) {
    await (live ? pause(300) : sleep(1500));
    r = await response(ref);
  }
  return r;
}

/** "an ALS crew", "a BLS crew", "an MICU crew" — by how the letters are said, not how they are spelt. */
const withArticle = (kind) => `${/^[AEFHILMNORSX]/.test(kind) ? 'an' : 'a'} ${kind}`;

function whereIsHelp(r) {
  if (!r.unit) return 'An ambulance is being assigned to this incident right now';
  const crew = r.unitKind ? `${r.unit}, ${withArticle(r.unitKind)} crew,` : r.unit;
  if (['onscene', 'transporting', 'at_hospital'].includes(r.state)) return `${r.unit} is already on scene with them`;
  if (r.etaSec == null) return `${crew} has been sent and is on the way to you`;
  if (r.etaSec < 45) return `${crew} is almost with you — under a minute away`;
  return `${crew} is on the way to you — about ${mins(r.etaSec)} ${mins(r.etaSec) === 1 ? 'minute' : 'minutes'} away`;
}

const tagsOf = (g = {}) => [
  ...(g.vehicles != null ? [{ label: 'Vehicles', value: String(g.vehicles) }] : []),
  ...(g.trapped ? [{ label: 'Trapped', value: String(g.trapped), tone: 'bad' }] : []),
  ...(g.injured ? [{ label: 'Hurt', value: String(g.injured), tone: 'warn' }] : []),
  ...(g.fuel ? [{ label: 'Hazard', value: 'fuel smell', tone: 'bad' }] : []),
  ...(g.fire ? [{ label: 'Hazard', value: 'fire', tone: 'bad' }] : []),
  ...(g.unresponsive ? [{ label: 'Awake', value: 'no response', tone: 'bad' }] : []),
  ...(g.notBreathing ? [{ label: 'Breathing', value: 'not normal', tone: 'bad' }] : []),
  ...(g.heavyBleeding === false ? [{ label: 'Bleeding', value: 'none heavy', tone: 'good' }] : []),
];

/** What a caller of a road crash is told to do, from what they have said — protocol, not improvisation. */
function adviceFor(f) {
  const out = [];
  if (f.what === 'collision' || f.vehicles) out.push('Switch your hazard lights on and stay well back from the traffic');
  if (f.fuel || f.fire) out.push('No smoking and no flames near the vehicles — keep everyone upwind');
  if (f.trapped) out.push('Do not try to pull the trapped driver out; keep talking to him, the crew carry the cutting equipment');
  if (f.injured) out.push('Keep the other driver sitting still and do not move him unless there is fire');
  return out;
}

/** Open incidents around the handset that this call could be a second report of. */
async function candidatesNear(at, receivedAt) {
  const { rows } = await pool.query(`
    SELECT i.id, i.ref, i.kind, i.priority, i.source, i.reported_at, i.zone_id, i.patients_count,
           ST_X(i.geom) AS lng, ST_Y(i.geom) AS lat
      FROM incidents i
     WHERE i.state NOT IN ('closed', 'cancelled') AND NOT i.is_seed AND NOT i.is_resting
       AND i.reported_at > now() - ($4 || ' seconds')::interval
       AND ST_DWithin(i.geom::geography, ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography, $3)
     ORDER BY ST_Distance(i.geom::geography, ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography) LIMIT 5`,
  [at.lng, at.lat, LINK_RULES.radiusM, String(LINK_RULES.windowSec)]);
  return rows.map((r) => ({ ...r, reportedAt: new Date(r.reported_at).toISOString(), receivedAt }));
}

async function converse(call, s, near) {
  const turns = s.turns;
  const here = call.caller.location;

  // ANSWER
  await sleep(1100);
  const placeName = here.name ?? (near ? (near.access_note ?? '').split(' — ').slice(1).join(' — ') : null) ?? 'your location';
  say(call, 'ai', `999, Dubai Ambulance. I can see where you are — ${placeName || 'your location'}. Tell me what has happened.`);

  // CHECK — from the handset, before the caller has finished a sentence.
  await sleep(1300);
  let matched = null;
  for (const c of await candidatesNear(here, call.startedAt)) {
    const result = linkReports({ incident: { ref: c.ref, kind: c.kind, lng: c.lng, lat: c.lat, reportedAt: c.reportedAt, source: c.source }, call: { lng: here.lng, lat: here.lat, receivedAt: call.startedAt, what: null } });
    if (result.value.linked) { matched = { row: c, result }; break; }
  }

  let ctx; // { id, ref, inc }
  if (matched) {
    call.mode = 'linked';
    const { row, result } = matched;
    here.distanceM = result.value.distanceM;
    call.link = { ...result.value, at: nowIso(), method: result.method, caveats: result.caveats };
    attach(call, row.ref);
    const full = await incidents.incidentRow(pool, row.ref);
    ctx = { id: row.id, ref: row.ref, inc: full };
    const first = result.value.apartSec < 120 ? `${result.value.apartSec} s` : `${mins(result.value.apartSec)} min`;
    say(call, 'system', `Matched to ${row.ref} — ${result.value.distanceM} m from the ${row.source === 'sensor' ? 'camera event' : 'incident'}, ${first} after it was raised. Same incident: no second incident is opened.`);
    await announceLink(call, ctx, result.value, first);
  } else {
    call.mode = 'new';
    say(call, 'system', `Checked open incidents within ${LINK_RULES.radiusM} m of the handset — none. This is a new emergency.`);
    raise({
      key: `call:${call.id}`, level: 'warning', category: 'call',
      title: 'Incoming 999 call — the AI agent is answering',
      body: `${call.caller.number} · ${placeName}. No open incident within ${LINK_RULES.radiusM} m: the AI is taking the call as a new emergency and will decide the priority from the caller's answers.`,
      actions: [{ kind: 'open_call', label: 'Open call log', payload: { callId: call.id } }],
      speech: 'Incoming nine nine nine call. The AI agent is answering.',
      cooldownMs: 30_000,
    });
  }

  // ASK — the caller speaks; the AI answers from the live response.
  for (let i = 0; i < turns.length; i++) {
    const turn = turns[i];
    await sleep(i === 0 ? 1900 : 2500);
    if (turn.ask) { say(call, 'ai', turn.ask); await sleep(2800); }
    say(call, 'caller', turn.say, { tags: tagsOf(turn.gives), gives: turn.gives });

    if (call.mode === 'linked' && i === 0) {
      // Their own words now confirm the kind of emergency.
      const confirmed = linkReports({ incident: { ref: ctx.ref, kind: ctx.inc.kind, lng: ctx.inc.lng, lat: ctx.inc.lat, reportedAt: new Date(ctx.inc.reported_at).toISOString(), source: ctx.inc.source }, call: { lng: here.lng, lat: here.lat, receivedAt: call.startedAt, what: turn.gives?.what ?? null } });
      call.link.factors = confirmed.value.factors;
      await sleep(2400);
      const r1 = await response(ctx.ref);
      say(call, 'ai', `Thank you — we already know about this one. ${whereIsHelp(r1)}. I am adding what you tell me to the job we already have, not opening a second one.`);
    }
    if (call.mode === 'new' && turn.decide) ctx = await decideAndDispatch(call, s, here, placeName);
  }

  // A script with no explicit decision point is decided once the caller has finished answering.
  if (call.mode === 'new' && !ctx) ctx = await decideAndDispatch(call, s, here, placeName);

  // COACH, and close.
  const facts = collectFacts(call.turns);
  await sleep(2400);
  if (call.mode === 'linked') {
    const r2 = await response(ctx.ref);
    const advice = adviceFor(facts);
    say(call, 'ai', `${advice.length ? `${advice.join('. ')}. ` : ''}${whereIsHelp(r2)}. Stay on the line with me.`,
      { tags: advice.length ? [{ label: 'Advice given', value: `${advice.length} instruction${advice.length === 1 ? '' : 's'}`, tone: 'ai' }] : [] });
  } else if (ctx) {
    const r2 = await waitForUnit(ctx.ref, 35_000);
    say(call, 'ai', `${whereIsHelp(r2)}. ${s.keepGoing ?? 'Stay on the line with me'}.`, { tags: r2.unit ? [{ label: 'Dispatched', value: `${r2.unit}${r2.etaSec != null ? ` · ${mins(r2.etaSec)} min` : ''}`, tone: 'good' }] : [] });
  }
  await sleep(3000);
  say(call, 'caller', s.closing);
  await sleep(2200);
  say(call, 'ai', 'You are doing everything right. The crew will have what you told me. Call back on 999 if anything changes.');
  await sleep(2200);
  if (ctx) await end(call, ctx);
}

/** The room is told at once: two reports, one incident. */
async function announceLink(call, ctx, link, first) {
  const { ref, inc } = ctx;
  detection.noteCall(ref);
  const row = await incidents.insertTimeline(pool, ctx.id, {
    ts: nowIso(), stage: 'call_linked', actorKind: 'system', actorId: AI_CALL.ref, agencyCode: 'DCAS',
    label: `Second report — a 999 call matched to ${ref} (${link.distanceM} m, ${first} after the ${inc.source === 'sensor' ? 'camera' : 'first report'}) · linked, no new incident`,
    detail: { callId: call.id, caller: call.caller.number, distanceM: link.distanceM, apartSec: link.apartSec, factors: link.factors, rules: link.rules, simulated: true },
  });
  fanout.incidentTimeline(ref, row);
  raise({
    key: `second-report:${call.id}`, level: 'warning', category: 'duplicate', priority: inc.priority,
    incidentRef: ref, zoneRef: inc.zone_ref ?? null,
    title: `Same incident, second report — a 999 caller is on the line about ${ref}`,
    body: `${link.distanceM} m from the ${inc.source === 'sensor' ? 'camera event' : 'incident'}, ${first} after it was raised. The AI is taking the call and has linked it: no second incident, no second ambulance.`,
    actions: [{ kind: 'open_incident', label: 'Open call log', payload: { incidentRef: ref } }],
    speech: 'Second report. A nine nine nine caller is describing the incident already open. The call has been linked, no new incident.',
    // Bell and feed, not a popup: the dashboard's live call card (web LiveCallCard) already
    // shows the match as it is made, and a centred popup over it hid the conversation.
    popup: false,
    cooldownMs: 30_000,
  });
}

/** NEW only — decide the priority from the answers, open the incident, hand it to dispatch. */
async function decideAndDispatch(call, s, here, placeName, { quiet = false } = {}) {
  const facts = collectFacts(call.turns);
  const triage = triageCall(facts, { from: call.startedAt, to: nowIso() });
  const t = triage.value;
  const handlingSec = Math.round((Date.now() - Date.parse(call.startedAt)) / 1000);
  call.triage = {
    priority: t.priority, kind: t.kind, kindLabel: kindLabel(t.kind), patients: t.patients, why: t.why,
    rules: t.rules.map((r) => ({ label: r.label, detail: r.detail, sets: r.sets })),
    method: triage.method, caveats: triage.caveats, decidedAt: nowIso(), handlingSec, applied: true,
  };
  say(call, 'system', `AI triage — ${t.priority} · ${kindLabel(t.kind)}: ${t.why}. Opening the incident.`,
    { tags: [{ label: 'Priority', value: t.priority, tone: t.priority === 'P1' ? 'bad' : 'warn' }] });

  const { incident, incidentId } = await incidentsSvc.create({
    kind: t.kind, priority: t.priority, patientsCount: t.patients, chiefComplaint: t.complaint,
    accessNote: `${kindLabel(t.kind)} — ${placeName}`, lng: here.lng, lat: here.lat,
    source: 'call_999', callerPhone: call.caller.number, callerRole: 'bystander',
  }, AI_CALL);
  const ref = incident.ref;
  attach(call, ref);
  const inc = await incidents.incidentRow(pool, ref);
  const ctx = { id: incidentId, ref, inc };
  detection.noteCall(ref);

  const row = await incidents.insertTimeline(pool, incidentId, {
    ts: nowIso(), stage: 'call_triage', actorKind: 'system', actorId: AI_CALL.ref, agencyCode: 'DCAS',
    label: `AI call-taker decided ${t.priority} · ${kindLabel(t.kind)} from the caller's answers — ${t.why}`,
    detail: { callId: call.id, priority: t.priority, kind: t.kind, patients: t.patients, rules: call.triage.rules, method: triage.method, handlingSec, simulated: true },
  });
  fanout.incidentTimeline(ref, row);
  bus.publish('call:incident', { callId: call.id, incidentRef: ref });
  say(call, 'system', `Incident ${ref} opened · ${t.priority} · handed to AI dispatch`);
  // A live call's agent words its own line from the dispatch (services/liveCall.js).
  if (!quiet) say(call, 'ai', 'This is an emergency — I am sending an ambulance now. Stay on the line and I will tell you how to help until they arrive.');
  return ctx;
}

async function end(call, ctx) {
  if (call.status === 'ended') return;
  const { ref, inc } = ctx;
  call.status = 'ended';
  call.endedAt = nowIso();
  call.durationSec = Math.round((Date.parse(call.endedAt) - Date.parse(call.startedAt)) / 1000);
  say(call, 'system', `Call ended · ${clock(call.durationSec)}`);

  const facts = collectFacts(call.turns);
  const r = await response(ref);
  const { n: assignments } = (await one(
    `SELECT COUNT(*)::int AS n FROM assignments a JOIN incidents i ON i.id = a.incident_id
      WHERE i.ref = $1 AND a.state NOT IN ('declined', 'cancelled', 'timed_out')`, [ref])) ?? { n: 0 };
  const added = [
    facts.trapped ? 'a driver trapped' : null, facts.fuel ? 'a smell of petrol' : null, facts.fire ? 'fire' : null,
    facts.injured ? `${facts.injured} hurt outside the vehicle` : null,
    facts.unresponsive ? 'no response' : null, facts.notBreathing ? 'not breathing normally' : null,
  ].filter(Boolean);

  if (call.mode === 'linked') {
    // The caller's answers, put to the same triage — does the priority already set still hold?
    const re = triageCall(facts, { from: call.startedAt, to: call.endedAt }).value;
    const current = inc.priority;
    let applied = false;
    if (moreUrgent(re.priority, current)) {
      try {
        await incidentsSvc.update(ref, { priority: re.priority }, AI_CALL);
        applied = true;
      } catch (err) {
        logger.warn({ err: err.message, incident: ref }, '[call-taker] priority upgrade not applied');
      }
    }
    call.triage = {
      priority: applied ? re.priority : current, kind: inc.kind, kindLabel: kindLabel(inc.kind), patients: inc.patients_count, why: re.why,
      rules: re.rules.map((x) => ({ label: x.label, detail: x.detail, sets: x.sets })), method: 'call-triage-rules-v1',
      caveats: ['Rules-based; not a clinical determinant'], decidedAt: call.endedAt, handlingSec: null, applied,
      previous: current, recommended: re.priority,
    };
    call.handling = [
      { ok: true, text: `Matched to ${ref} by location (${call.link.distanceM} m) and time — one incident, not two` },
      { ok: true, text: 'No second incident opened' },
      { ok: assignments <= 1, text: r.unit ? `No second ambulance — ${r.unit} stays the only unit on this job` : 'No second dispatch — the one decision stands' },
      { ok: true, text: applied ? `Priority raised ${current} → ${re.priority} from what the caller reported` : `Priority ${current} stands — the caller's answers agree (${re.priority} on their own)` },
      { ok: true, text: `Caller told: ${whereIsHelp(r)}` },
      ...(added.length ? [{ ok: true, text: `Added to the record: ${added.join(', ')}` }] : [{ ok: true, text: 'Caller confirms what the camera saw — nothing new to add' }]),
      ...(facts.trapped || facts.fuel || facts.fire ? [{ ok: true, text: 'AI advisory updated: Civil Defence is now expected to be asked to attend' }] : []),
    ];
  } else {
    const t = call.triage;
    call.handling = [
      { ok: true, text: `Answered by the AI; incident opened ${clock(t.handlingSec)} into the call` },
      { ok: true, text: `Priority ${t.priority} decided from the caller's answers: ${t.why}` },
      { ok: true, text: `${ref} opened as ${t.kindLabel} — ${t.patients} ${t.patients === 1 ? 'patient' : 'patients'}` },
      { ok: Boolean(r.unit), text: r.unit ? `AI dispatch sent ${r.unit}${r.unitKind ? ` (${r.unitKind})` : ''}${r.etaSec != null ? ` — ${mins(r.etaSec)} min away` : ''}` : 'AI dispatch is still assigning an ambulance' },
      ...(facts.notBreathing ? [{ ok: true, text: 'CPR coached over the phone until the crew takes over' }] : []),
      ...(added.length ? [{ ok: true, text: `Understood from the call: ${added.join(', ')}` }] : []),
    ];
  }

  const snapshot = publicCall(call);
  keep(snapshot);
  fanout.callUpdate(snapshot);   // the handling list, now that it is known
  const row = await incidents.insertTimeline(pool, ctx.id, {
    ts: call.endedAt, stage: 'call_ended', actorKind: 'system', actorId: AI_CALL.ref, agencyCode: 'DCAS',
    label: `AI took the 999 call (${clock(call.durationSec)}) — ${added.length ? `caller reported ${added.join(', ')}` : 'confirms what the camera saw'}`,
    detail: { call: snapshot },
  });
  fanout.incidentTimeline(ref, row);
  bus.publish('call:ended', { incidentRef: ref, callId: call.id, facts });
  logger.info({ incident: ref, call: call.id, mode: call.mode, durationSec: call.durationSec }, '[call-taker] call handled');
}

// ── For the live 998 call (services/liveCall.js) ─────────────────────────────────
// The same pipeline, driven by a real caller instead of a script. Exposed as one object so
// the scripted path above stays exactly as it is.
/**
 * A live call's later answers can make the incident more urgent than when it was opened
 * ("he has stopped breathing"). Raised at once, never lowered. Returns the new priority, or null.
 */
async function raiseIfWorse(call, ctx) {
  const re = triageCall(collectFacts(call.turns), { from: call.startedAt, to: nowIso() }).value;
  const inc = await incidents.incidentRow(pool, ctx.ref);
  if (!inc || inc.state === 'closed' || !moreUrgent(re.priority, inc.priority)) return null;
  await incidentsSvc.update(ctx.ref, { priority: re.priority }, AI_CALL);
  say(call, 'system', `Priority raised ${inc.priority} → ${re.priority} from what the caller said: ${re.why}`,
    { tags: [{ label: 'Priority', value: re.priority, tone: re.priority === 'P1' ? 'bad' : 'warn' }] });
  return re.priority;
}

export const pipeline = {
  all, publicCall, say, attach, keep, candidatesNear, announceLink, decideAndDispatch, end, raiseIfWorse,
  response, waitForUnit, whereIsHelp, tagsOf, mins, clock,
  register(call) { calls.set(call.id, [call]); },
  nextId: () => `CALL-${Date.now().toString(36).slice(-4).toUpperCase()}${String(++seq).padStart(2, '0')}`,
};
