/**
 * A LIVE 998 call: a real person on a phone, and the AI call-taker answering.
 *
 * The demonstration at the stand: the edge camera sees a visitor fall and stay still, ERSS
 * opens the incident and sends Medic 50. Seconds later somebody nearby opens the ERSS app on
 * their own phone, taps 998 and says "someone fell down at GITEX, please send an ambulance".
 * What the room should see on the dashboard, as it is said:
 *
 *   - the call arrives live (call:update, the LiveCallCard) — the caller's words typing in;
 *   - ERSS matches the handset's place to the fall the camera raised → SAME incident, no
 *     second ambulance, and the AI tells the caller which ambulance is coming and how far;
 *   - the caller's answers (awake? breathing? head?) land on the incident and re-check the
 *     priority, and the record is kept on the incident when the call ends.
 *
 * The pipeline (matching, triage, dispatch, the record) is services/callTaker.js — the one the
 * scripted calls use. This file drives it from the phone, and services/callAgent.js words
 * each AI line (xAI Grok, the rules behind it). Speech is turned into text ON THE PHONE
 * (the browser's speech recognition) and the reply is spoken there; only text travels.
 */

import { pool } from '../lib/db.js';
import { nowIso } from '../lib/clock.js';
import { logger } from '../lib/logger.js';
import { AppError, notFound } from '../lib/errors.js';
import * as incidents from '../repos/incidents.js';
import * as fleet from '../repos/fleet.js';
import * as fanout from '../realtime/fanout.js';
import * as detection from '../engines/detection.js';
import { linkReports, RULES as LINK_RULES } from '../engines/secondReport.js';
import { collectFacts, factRows, triageCall } from '../engines/callTriage.js';
import { raise, kindLabel } from './alerts.js';
import { pipeline as P } from './callTaker.js';
import { extractFacts, respond, FIRST_AID, agentStatus, arWords, hiWords, AR_END, HI_END, spoken } from './callAgent.js';
import { transcribe, synthesize, voiceStatus, VoiceError } from './callVoice.js';

/**
 * The names speech-to-text gets wrong on this line, put right before anything reads them
 * (the transcript on the dashboard, the facts, the agent). "Guide Text" is what a phone's
 * recogniser actually wrote for "GITEX" in rehearsal.
 */
export function normaliseHeard(text) {
  return String(text ?? '')
    .replace(/\b(guide|guy|gai|gee|git|ji|jai|gi)[\s-]?(x|ex|ecks|text|techs|tex|tax|tech|teks)\b/gi, 'GITEX')
    .replace(/\bgitex\b/gi, 'GITEX')
    .replace(/\bmedic (fifty|50)[\s-]?(two|2)\b/gi, 'Medic 52')
    .replace(/\s+/g, ' ')
    .trim();
}

/** A phone that went away without hanging up is closed after this long without a word. */
const LIVE_IDLE_MS = 6 * 60_000;

function findCall(id, user) {
  const c = P.all().find((x) => x.id === id && x.live);
  if (!c) throw notFound('Call');
  if (user && c.ownerId != null && c.ownerId !== user.id && user.role !== 'admin') {
    throw new AppError('forbidden', 403, 'This call belongs to another caller');
  }
  return c;
}

const greetingFor = (lang, place) => (lang === 'ar'
  ? `الإسعاف، تسعة تسعة ثمانية. ${place ? `أرى أنك في ${place}` : 'وصلني موقعك من هاتفك'}. أخبرني ماذا حدث.`
  : `998, Dubai Ambulance. ${place ? `I can see you are at ${place}` : 'I have your location from your phone'}. Tell me what has happened.`);

/** A caller whose call is still being put through: a second tap waits for the first. */
const ringing = new Map();

/** Ring 998 from the app. Returns once the AI has picked up and said its first line. */
export async function start(args) {
  const pending = ringing.get(args.user.id);
  if (pending) return { ...(await pending), resumed: true, voice: voiceStatus() };
  const p = putThrough(args);
  ringing.set(args.user.id, p);
  try { return { ...(await p), voice: voiceStatus() }; } finally { ringing.delete(args.user.id); }
}

async function putThrough({ user, lng, lat, accuracy = null, placeName = null, lang = 'en' }) {
  // One live call per caller: a second tap re-joins the call already ringing.
  // A call the AI is closing (its goodbye said, the line drops 1.5 s later) is not re-joined.
  const open = P.all().find((c) => c.live && c.status === 'live' && !c.closing && c.ownerId === user.id);
  if (open) return { call: P.publicCall(open), greeting: open.transcript.find((l) => l.speaker === 'ai')?.text ?? null, resumed: true };

  const call = {
    id: P.nextId(), incidentRef: null, channel: '998', status: 'live', mode: null, live: true, ownerId: user.id,
    startedAt: nowIso(), endedAt: null, durationSec: null,
    caller: {
      number: user.phone ?? `${user.name} · ERSS app`,
      name: user.name,
      language: lang === 'ar' ? 'Arabic' : lang === 'hi' ? 'Hindi' : 'English',
      location: {
        lng, lat, name: placeName, distanceM: null,
        method: accuracy != null ? `Handset location ±${Math.round(accuracy)} m — live` : 'Handset location — live',
      },
    },
    link: null, triage: null, transcript: [], facts: null, handling: [], turns: [],
    history: [], partial: null, ctx: null, lang, chosenLang: lang, lastAt: Date.now(),
    agent: { ...agentStatus(), grokTurns: 0, rulesTurns: 0 },
  };
  P.register(call);
  P.say(call, 'system', `Incoming 998 call · ${call.caller.name} · live caller`);

  // CHECK — is this an emergency ERSS already has? (the stand camera's fall, an earlier caller)
  const here = call.caller.location;
  let matched = null;
  for (const c of await P.candidatesNear(here, call.startedAt)) {
    const result = linkReports({
      incident: { ref: c.ref, kind: c.kind, lng: c.lng, lat: c.lat, reportedAt: c.reportedAt, source: c.source },
      call: { lng: here.lng, lat: here.lat, receivedAt: call.startedAt, what: null },
    });
    if (result.value.linked) { matched = { row: c, result }; break; }
  }
  if (matched) {
    call.mode = 'linked';
    const { row, result } = matched;
    here.distanceM = result.value.distanceM;
    call.link = { ...result.value, at: nowIso(), method: result.method, caveats: result.caveats };
    P.attach(call, row.ref);
    const full = await incidents.incidentRow(pool, row.ref);
    call.ctx = { id: row.id, ref: row.ref, inc: full };
    const first = result.value.apartSec < 120 ? `${result.value.apartSec} s` : `${P.mins(result.value.apartSec)} min`;
    P.say(call, 'system', `Matched to ${row.ref} — ${result.value.distanceM} m from the ${row.source === 'sensor' ? 'camera event' : 'incident'}, ${first} after it was raised. Same incident: no second incident is opened.`);
    await P.announceLink(call, call.ctx, result.value, first);
  } else {
    call.mode = 'new';
    P.say(call, 'system', `Checked open incidents within ${LINK_RULES.radiusM} m of the handset — none. This is a new emergency.`);
    raise({
      key: `call:${call.id}`, level: 'warning', category: 'call',
      title: 'Incoming 998 call — a live caller, the AI agent is answering',
      body: `${call.caller.name} · ${here.name ?? 'location from the handset'}. No open incident within ${LINK_RULES.radiusM} m: the AI is taking it as a new emergency.`,
      actions: [{ kind: 'open_call', label: 'Open call log', payload: { callId: call.id } }],
      speech: 'Incoming nine nine eight call. The AI agent is answering.',
      cooldownMs: 30_000,
    });
  }

  const greeting = greetingFor(lang, here.name);
  P.say(call, 'ai', greeting);
  call.history.push({ role: 'assistant', content: greeting });
  logger.info({ call: call.id, mode: call.mode, incident: call.ctx?.ref ?? null, agent: call.agent.ready ? call.agent.model : 'rules' }, '[live-call] answered');
  return { call: P.publicCall(call), greeting };
}

/** What the caller is saying right now, before they finish — the dashboard shows it typing. */
export function partial(id, user, text) {
  const c = findCall(id, user);
  if (c.status !== 'live') return;
  c.partial = normaliseHeard(String(text ?? '').slice(0, 240)) || null;
  c.lastAt = Date.now();
  if (Date.now() - (c.partialAt ?? 0) < 350) return;
  c.partialAt = Date.now();
  fanout.callUpdate(P.publicCall(c));
}

// ── What the agent knows, every turn ─────────────────────────────────────────

const knownList = (f) => [
  f.what ? `what happened: ${f.what}` : null,
  f.unresponsive ? 'NOT responding' : f.awake ? 'awake and answering' : null,
  f.notBreathing ? 'NOT breathing normally' : f.breathing ? 'breathing' : null,
  f.heavyBleeding ? 'heavy bleeding' : f.bleedingDenied ? 'no heavy bleeding' : null,
  f.headInjury ? 'hit their head' : null,
  f.ageYears != null ? `about ${f.ageYears} years old` : f.elderly ? 'elderly' : null,
  f.patients ? `${f.patients} patient(s)` : null,
  ...(f.notes ?? []).map((n) => `note: ${n}`),
].filter(Boolean);

/** The next protocol question nobody has answered yet — the rules' line, the model's guide. */
function nextQuestion(f, described = true) {
  // During CPR the only job is the compressions: no more questions.
  if (f.notBreathing) return null;
  // A new call where nothing has been described yet: there may be no patient at all.
  if (!described) return 'What is your emergency? Tell me what has happened.';
  if (!f.awake && !f.unresponsive) return 'Is the person awake — do they answer you when you speak to them?';
  if (!f.breathing && !f.notBreathing) return 'Are they breathing normally? Watch their chest for a few seconds.';
  if (!f.heavyBleeding && !f.bleedingDenied) return 'Can you see any heavy bleeding?';
  if (f.what === 'fall' && !f.headInjury && f.ageYears == null && !f.elderly) return 'Did they hit their head when they fell, and roughly how old are they?';
  return null;
}

/** The caller is done: a goodbye, or the crew is with the patient (English, Arabic, Hindi). */
// "No, the ambulance is not here yet" and "Thank you, he fell and hit his head" are not goodbyes.
const CREW_HERE = String.raw`\b(they|crew|ambulance|paramedics?|medics?|people)\b(?:(?!\b(not|n't|yet|still|when|how|where|long|soon|coming)\b)[^?])*\b(are here|is here|here now|arrived|came|reached|got here|with (him|her|them)|taken over|took over)\b`;
const GOODBYE = new RegExp(String.raw`^\W*(ok(ay)?\W+)?(thank(s| you)( so much| very much)?|bye|goodbye|that'?s all)(\W+(bye|goodbye|that'?s all))?\W*$|\b(bye|goodbye|hang(ing)? up)\b|${CREW_HERE}|مع السلامة|^\W*شكرا\W*$|وصلوا|وصل الإسعاف|^\W*धन्यवाद\W*$|अलविदा|आ गए`, 'i');

/**
 * The caller says there is no emergency: all fine, a mistake, a test, a wrong number.
 * Only ever read together with "no emergency described" (see hasEmergency): "I'm fine but my
 * friend collapsed" is an emergency.
 */
const ALL_CLEAR = /\b(every(thing|one|body)('?s| is| are)? (fine|ok(ay)?|alright|all right|good|well)|all (good|fine|ok(ay)?)|no emergency|nobody('?s| is) hurt|no one('?s| is) hurt|false alarm|wrong number|by (mistake|accident)|mistake(n)?ly|just (testing|a test|checking)|test(ing)? (call|the (line|app))|never ?mind|nothing('?s| is)? (wrong|happened)|(i'?m|we'?re|i am|we are) (fine|ok(ay)?|alright|all right|good)( now)?)\b|كل (شي|شيء) (تمام|بخير)|كله تمام|بالغلط|بالخطأ|لا (توجد|يوجد) (حالة )?طوارئ|सब ठीक|गलती से|कोई (इमरजेंसी|आपात)/i;

/** Words that describe an emergency, beyond what extractFacts already classifies. */
const EMERGENCY_WORDS = new RegExp([
  String.raw`\b(help|emergency|ambulance|hurt|injur(ed|y)|pain|bleed(ing)?|blood|fell|fall(en)?|collaps\w*|unconscious|not breathing|breath(e|ing)|accident|crash|collision|sick|ill|unwell|not (feeling )?well|dizzy|faint(ed)?|passed out|seizure|fit|stroke|heart|chest|chok\w*|burn(ed|t)?|cut|broken|fracture|allerg\w*|pregnan\w*|labou?r|overdose|drown\w*|stabbed|shot|fight|attack(ed)?|fire|smoke|dying|dead|vomit\w*|diabet\w*)\b`,
  arWords('مساعدة', 'ساعدوني', 'ساعدني', 'إسعاف', 'اسعاف', 'طوارئ', `سقط${AR_END}`, `وقع${AR_END}`, `طاح${AR_END}`, 'ينزف', 'تنزف', 'نزيف', 'دم', 'لا يتنفس', 'ما يتنفس', 'فاقد الوعي', 'مغمى', 'ألم', `حادث${AR_END}`, 'حريق', 'مريض', 'مريضة'),
  hiWords('मदद', 'बचाओ', 'एम्बुलेंस', `गिर${HI_END}`, 'खून', 'सांस', 'साँस', 'बेहोश(?:ी)?', 'दर्द', 'दुर्घटना', 'आग', 'बीमार'),
].join('|'), 'iu');
/** Denials that contain an emergency word, read out of a line before EMERGENCY_WORDS is. */
const DENIED = new RegExp([
  String.raw`\b(no|not|nobody|no one|nothing|don'?t|do not|doesn'?t|does not|didn'?t|without|never)\b(\s+(an?|any|is|'s|was|need|needs|needed|really|one|got|get|seriously|badly))*\s+(help|emergency|ambulance|hurt|injur(ed|y|ies)|pain|bleeding|blood|accident|sick|ill)\b`,
  String.raw`\b(help|emergency|ambulance)\s+(is\s+)?not\s+needed\b`,
  arWords('لا (?:توجد|يوجد) (?:حالة )?طوارئ', 'ما (?:في|فيه) (?:شي|طوارئ)', 'ما (?:احتاج|نحتاج|أحتاج) (?:ل)?(?:إسعاف|اسعاف|مساعدة)', 'محد (?:تعور|مصاب)'),
  hiWords('कोई (?:इमरजेंसी|आपात|दिक्कत|समस्या) नहीं', 'एम्बुलेंस (?:की )?(?:ज़रूरत|जरूरत) नहीं', 'मदद (?:की )?(?:ज़रूरत|जरूरत) नहीं'),
].join('|'), 'giu');
const describesEmergency = (text) => EMERGENCY_WORDS.test(String(text).normalize('NFC').replace(DENIED, ' '));

/** Has the caller described an emergency yet (facts, or emergency words in anything they said)? */
function hasEmergency(f, c) {
  if (f.what || f.notBreathing || f.unresponsive || f.heavyBleeding || f.headInjury) return true;
  return c.transcript.some((l) => l.speaker === 'caller' && describesEmergency(l.text));
}

/** The close when there was no emergency, in the caller's language. */
const ALL_CLEAR_REPLY = {
  en: 'I am glad everyone is fine. If anything changes, call 998 again. Goodbye.',
  ar: 'يسعدني أن الجميع بخير. إذا تغيّر أي شيء، اتصل بـ 998 مرة أخرى. مع السلامة.',
  hi: 'खुशी है कि सब ठीक हैं। अगर कुछ बदले तो फिर से 998 पर कॉल करें। नमस्ते।',
};

/** The crew has reached the patient, or the caller explicitly ends the call. */
const CREW_HERE_OR_BYE = new RegExp(String.raw`\b(bye|goodbye|hang(ing)? up)\b|${CREW_HERE}|مع السلامة|وصلوا|وصل الإسعاف|अलविदा|आ गए`, 'i');

/** The first aid this patient needs now, by the caller's answers (the protocol's order). */
function dueAid(f) {
  if (f.notBreathing) return 'not_breathing';
  if (f.heavyBleeding) return 'bleeding';
  if (f.unresponsive && f.breathing) return 'unresponsive_breathing';
  if (f.headInjury) return 'head_injury';
  return null;
}

/** The camera's evidence, as a line — what the AI can tell the caller ERSS already saw. */
function cameraLine(ref) {
  const d = detection.forIncident(ref);
  if (!d) return null;
  const rows = (d.evidence ?? []).filter((e) => /down|posture|movement|people|torso|drop|demo/i.test(e.label)).slice(0, 5);
  return `the camera AI saw: ${rows.map((e) => `${e.label} ${e.value}`).join('; ') || 'a person down, not moving'}`;
}

async function contextFor(c) {
  const f = collectFacts(c.turns);
  const ref = c.ctx?.ref ?? null;
  const r = ref ? await P.response(ref) : null;
  const inc = ref ? await incidents.incidentRow(pool, ref) : null;
  const gst = new Date(Date.now() + 4 * 3600_000).toISOString().slice(11, 16);
  return [
    `time: ${gst} Dubai`,
    `caller: ${c.caller.name}, speaking ${c.caller.language}, at ${c.caller.location.name ?? 'their handset location'}`,
    `call mode: ${c.mode}${c.mode === 'linked' ? ` — ERSS already had this incident before the call; the handset is ${c.link?.distanceM ?? '?'} m from it` : ''}`,
    inc
      ? `incident: ${inc.ref} · ${kindLabel(inc.kind)} · priority ${inc.priority} · ${inc.source === 'sensor' ? 'raised by the camera AI at the stand' : 'opened from this call'}${inc.access_note ? ` · access: ${inc.access_note}` : ''}`
      : 'incident: none yet',
    ref ? cameraLine(ref) : null,
    r
      ? `ambulance: ${r.unit ? `${r.unit}${r.unitKind ? ` (${r.unitKind} crew)` : ''}, ${r.state}${r.etaSec != null ? `, about ${P.mins(r.etaSec)} minute(s) away` : ''}${r.hospital ? `, going to ${r.hospital}` : ''}` : 'being assigned right now'}`
      : 'ambulance: none sent yet',
    `known from the caller: ${knownList(f).join('; ') || 'nothing yet'}`,
    `next unanswered question: ${nextQuestion(f, c.mode !== 'new' || Boolean(c.ctx) || hasEmergency(f, c)) ?? 'none — give first aid guidance and reassure'}`,
  ].filter(Boolean).join('\n');
}

/** The rules' line: what an experienced call-taker says next, from the facts. Never empty. */
async function rulesReply(c, firstCallerTurn) {
  const f = collectFacts(c.turns);
  const ref = c.ctx?.ref ?? null;
  const r = ref ? await P.response(ref) : null;
  const parts = [];
  if (firstCallerTurn && c.mode === 'linked') {
    parts.push(`Thank you — we already know about this${c.ctx?.inc?.source === 'sensor' ? '; the camera at the stand detected the fall' : ''}. ${P.whereIsHelp(r)}.`);
  } else if (firstCallerTurn && ref) {
    parts.push(`I am sending an ambulance now. ${P.whereIsHelp(r)}.`);
  }
  // First aid once per topic: the caller is already doing what they were told. CPR is the
  // exception, said again every turn until the crew takes over.
  const given = (c.aidGiven ??= new Set());
  const aid = (key) => { if (key === 'not_breathing' || !given.has(key)) { given.add(key); parts.push(FIRST_AID[key]); } };
  if (f.notBreathing) aid('not_breathing');
  else if (f.heavyBleeding) aid('bleeding');
  else if (f.unresponsive && f.breathing) aid('unresponsive_breathing');
  const q = nextQuestion(f, c.mode !== 'new' || Boolean(ref) || hasEmergency(f, c));
  if (q && !f.notBreathing) parts.push(q);
  else if (!q && !f.notBreathing && !f.heavyBleeding) {
    aid(f.headInjury ? 'head_injury' : 'fall');
    if (r?.unit) parts.push(`${P.whereIsHelp(r)}. Stay with them; I am staying on the line.`);
  }
  if (!parts.length) parts.push(`${r ? `${P.whereIsHelp(r)}. ` : ''}Stay with them and tell me if anything changes.`);
  return { reply: parts.join(' ') };
}

// ── A turn ───────────────────────────────────────────────────────────────────

/** One thing the caller said; returns what the AI says back (and puts both on the dashboard). */
export async function turn(id, user, text) {
  const c = findCall(id, user);
  if (c.status !== 'live' || c.closing) throw new AppError('conflict', 409, 'This call has ended');
  const words = normaliseHeard(String(text ?? '').trim().slice(0, 600));
  if (!words) throw new AppError('validation_failed', 400, 'Say something first');
  // One turn at a time per call. The same line sent twice (a double tap, a retried upload) gets
  // the answer already being worked out; a different line waits for it, then is answered.
  if (c.inflight?.words === words) return c.inflight.done;
  const before = c.inflight?.done.catch(() => {});
  const done = (async () => {
    await before;
    if (c.status !== 'live' || c.closing) throw new AppError('conflict', 409, 'This call has ended');
    return turnNow(c, words);
  })();
  c.inflight = { words, done };
  try {
    return await done;
  } finally {
    if (c.inflight?.done === done) c.inflight = null;
  }
}

async function turnNow(c, words) {
  c.partial = null;
  c.lastAt = Date.now();
  const callerTurns = c.transcript.filter((l) => l.speaker === 'caller').length;
  const gives = extractFacts(words);
  P.say(c, 'caller', words, { tags: P.tagsOf(gives), gives });

  // A NEW emergency goes out on the first description: the ambulance drives while the
  // questions continue. callTriage decides the priority; the model never has to remember to.
  // Only an emergency the caller has actually described: "can you hear me?" followed by
  // "everything is fine, bye" opens nothing and sends no one.
  const f = collectFacts(c.turns);
  const emergency = hasEmergency(f, c);
  const allClear = !emergency && ALL_CLEAR.test(words) && !/\?|can you hear|are you there|hello/i.test(words);
  if (c.mode === 'new' && !c.ctx && allClear) {
    const reply = ALL_CLEAR_REPLY[c.lang] ?? ALL_CLEAR_REPLY.en;
    c.history.push({ role: 'user', content: words }, { role: 'assistant', content: reply });
    c.agent.rulesTurns += 1;
    P.say(c, 'ai', reply, { tags: [{ label: 'No emergency', value: 'nothing sent', tone: 'good' }] });
    c.closing = true;
    setTimeout(() => { void end(c.id, null).catch(() => {}); }, 1500).unref?.();
    return { reply, call: P.publicCall(c), ended: true, engine: 'rules' };
  }
  if (c.mode === 'new' && !c.ctx && emergency) {
    try {
      c.ctx = await P.decideAndDispatch(c, null, c.caller.location, c.caller.location.name ?? "the caller's location", { quiet: true });
      // The AI dispatcher names the ambulance after its decision window (the countdown on the
      // dashboard); until then the caller hears that one is being sent, never a guessed name.
    } catch (err) {
      logger.warn({ err: err.message, call: c.id }, '[live-call] dispatch failed');
    }
  }

  let advice = false;
  // During CPR a "thank you" is not a goodbye: the line stays open until the crew is there
  // or the caller really says bye.
  const mayEnd = collectFacts(c.turns).notBreathing ? CREW_HERE_OR_BYE.test(words) : GOODBYE.test(words);
  const execute = async (name, args) => {
    // Reset (or hung up) mid-turn: the model's tools act on nothing.
    if (c.status !== 'live') return { error: 'The call has ended.' };
    switch (name) {
      case 'get_response_status': {
        if (!c.ctx) return { dispatched: false, note: 'No incident yet: call dispatch_ambulance once the caller has said what happened.' };
        const r = await P.waitForUnit(c.ctx.ref, 1200, { live: true });
        return { incident: c.ctx.ref, ...r, etaMinutes: r.etaSec != null ? P.mins(r.etaSec) : null, say: P.whereIsHelp(r) };
      }
      case 'get_incident_details': {
        if (!c.ctx) return { incident: null };
        const inc = await incidents.incidentRow(pool, c.ctx.ref);
        const d = detection.forIncident(c.ctx.ref);
        return {
          ref: inc?.ref, kind: kindLabel(inc?.kind), priority: inc?.priority,
          source: inc?.source === 'sensor' ? 'camera AI (the edge device at the stand)' : inc?.source,
          access: inc?.access_note ?? null, patients: inc?.patients_count,
          camera: d ? (d.evidence ?? []).map((e) => `${e.label}: ${e.value}`) : null,
        };
      }
      case 'record_caller_facts': {
        const g = {};
        if (args.what && args.what !== 'other') g.what = args.what;
        if (args.awake === true) g.awake = true;
        if (args.awake === false) g.unresponsive = true;
        if (args.breathingNormally === true) g.breathing = true;
        if (args.breathingNormally === false) g.notBreathing = true;
        if (typeof args.heavyBleeding === 'boolean') g.heavyBleeding = args.heavyBleeding;
        if (args.headInjury === true) g.headInjury = true;
        if (typeof args.ageYears === 'number') g.ageYears = args.ageYears;
        if (typeof args.patients === 'number') g.patients = args.patients;
        if (args.note) g.note = args.note;
        c.turns.push({ gives: g });
        c.facts = factRows(collectFacts(c.turns));
        fanout.callUpdate(P.publicCall(c));
        const tri = triageCall(collectFacts(c.turns), { from: c.startedAt, to: nowIso() }).value;
        return { recorded: Object.keys(g), priorityFromAnswers: tri.priority, why: tri.why, nextQuestion: nextQuestion(collectFacts(c.turns)) };
      }
      case 'dispatch_ambulance': {
        if (!c.ctx && ALL_CLEAR.test(words) && !hasEmergency(collectFacts(c.turns), c)) {
          return { dispatched: false, note: 'NOT sent: the caller says there is no emergency. Confirm everyone is fine and close the call.' };
        }
        if (!c.ctx) c.ctx = await P.decideAndDispatch(c, null, c.caller.location, c.caller.location.name ?? "the caller's location", { quiet: true });
        const r = await P.waitForUnit(c.ctx.ref, 1200, { live: true });
        return { incident: c.ctx.ref, alreadyKnown: c.mode === 'linked', ...r, say: P.whereIsHelp(r) };
      }
      case 'get_first_aid_instructions':
        advice = true;
        return { sayThis: FIRST_AID[args.topic] ?? FIRST_AID.general };
      case 'list_nearby_ambulances': {
        const here = c.caller.location;
        const units = (await fleet.listUnits(pool, { agency: 'DCAS' })).filter((u) => u.lng != null);
        const km = (u) => Math.hypot((u.lng - here.lng) * 101, (u.lat - here.lat) * 111);
        return {
          ambulances: units.sort((a, b) => km(a) - km(b)).slice(0, 4)
            .map((u) => ({ callsign: u.callsign, kind: u.kind, status: u.status, straightLineKm: Math.round(km(u) * 10) / 10, onIncident: u.currentIncidentRef })),
        };
      }
      case 'end_call':
        // The AI never hangs up on someone still asking for help: only on a goodbye, or the
        // crew at the patient.
        if (!mayEnd) return { ok: false, note: 'NOT ended: the caller has not said goodbye and the crew has not reached them. Keep helping and answer what they asked.' };
        return { ok: true, note: 'Say a one-line goodbye; the line closes after it.' };
      default:
        return { error: `Unknown tool ${name}` };
    }
  };

  const firstTurn = callerTurns === 0;
  // First aid the answers now call for, said once (CPR every turn). Put in front of the model
  // as the line to say, rather than hoping it calls get_first_aid_instructions.
  const given = (c.aidGiven ??= new Set());
  const due = dueAid(collectFacts(c.turns));
  const aidNow = due === 'not_breathing' && given.has('not_breathing') ? 'cpr_continue'
    : due && !given.has(due) ? due : null;
  let context = await contextFor(c);
  if (firstTurn && c.mode === 'linked') {
    context += `\nTHIS IS THE CALLER'S FIRST DESCRIPTION: start your reply by telling them ERSS already knows${c.ctx?.inc?.source === 'sensor' ? ' (the camera at the stand detected the fall)' : ''}, which ambulance is coming and how far away it is, THEN ask the next question.`;
  } else if (c.mode === 'new' && c.ctx && !c.toldDispatch) {
    // A new emergency: the caller hears that help is moving as soon as it is.
    c.toldDispatch = true;
    context += '\nTHE AMBULANCE HAS JUST BEEN SENT: tell the caller in one short sentence that an ambulance is on the way (the unit and how far, from the context), as part of this reply.';
  }
  if (c.mode === 'linked' && ALL_CLEAR.test(words)) {
    context += '\nTHE CALLER SAYS EVERYTHING IS FINE: ERSS keeps the incident open. Thank them, say the crew will still check on the person as a precaution, and ask them to stay nearby.';
  }
  if (aidNow) context += `\nFIRST AID TO GIVE NOW, faithfully and in short spoken words, before any question: ${FIRST_AID[aidNow]}`;
  const out = await respond({
    history: c.history,
    context,
    text: words,
    execute,
    fallback: () => rulesReply(c, firstTurn),
  });
  // The moment the stand is there for: on the first description of a known emergency, the
  // caller hears that ERSS already has it and which ambulance is coming. If the model left
  // that out, it is said first, in the same breath.
  if (firstTurn && c.mode === 'linked' && out.engine === 'grok' && (c.lang ?? 'en') === 'en') {
    const r0 = c.ctx ? await P.response(c.ctx.ref) : null;
    if (r0?.unit && !out.reply.includes(r0.unit)) {
      out.reply = `Thank you, we already know about this${c.ctx?.inc?.source === 'sensor' ? ' — the camera at the stand detected the fall' : ''}. ${P.whereIsHelp(r0)}. ${out.reply}`;
    }
  }
  // Only the ambulance ERSS actually sent is ever named, and no arrival time is promised
  // before one is assigned: a model that guessed a callsign or an ETA is corrected.
  if (out.engine === 'grok') {
    const rNow = c.ctx ? await P.response(c.ctx.ref) : null;
    const lang = c.lang ?? 'en';
    const generic = { en: 'the ambulance', ar: 'سيارة الإسعاف', hi: 'एम्बुलेंस' }[lang] ?? 'the ambulance';
    const UNIT = /\bMedic\s*\d+\b|(?:ال)?مسعف\s*[0-9٠-٩]+|मेडिक\s*[0-9०-९]+/g;
    if (UNIT.test(out.reply)) {
      out.reply = out.reply.replace(UNIT, (m) => (rNow?.unit && m.replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(/[०-९]/g, (d) => '०१२३४५६७८९'.indexOf(d)).replace(/\D/g, '') === rNow.unit.replace(/\D/g, '') ? m : (rNow?.unit ?? generic)))
        .replace(/(^|[.!?]\s+)the ambulance/g, '$1The ambulance');
    }
    if (!rNow?.unit && lang === 'en') {
      out.reply = out.reply
        .replace(/,?\s*(?:and\s+)?(?:it\s+|they\s+)?(?:should|will|is going to)\s+(?:be (?:there|with you|on (?:the )?scene)|arrive|reach you|get to you)[^.?!]*?\b(?:minutes?|shortly|soon)\b[^.?!,;]*/gi, '')
        .replace(/\s+([.?!])/g, '$1');
    }
  }
  // The crew is there: the caller is handing over, not starting another round of CPR.
  if (out.ended && mayEnd && (aidNow === 'cpr_continue')) {
    given.add(aidNow);
  } else if (out.engine === 'grok' && aidNow) {
    // The protocol line is not optional: if the model's words do not carry it, it goes first.
    const carries = { not_breathing: /chest|push|compress/i, cpr_continue: /chest|push|compress/i, bleeding: /press/i, unresponsive_breathing: /side|recovery/i, head_injury: /head|neck/i }[aidNow];
    if ((c.lang ?? 'en') === 'en' && carries && !carries.test(out.reply)) out.reply = `${FIRST_AID[aidNow]} ${out.reply}`;
    given.add(aidNow);
    advice = true;
  }
  if (out.engine === 'grok') { out.reply = spoken(out.reply); c.agent.grokTurns += 1; } else c.agent.rulesTurns += 1;
  c.agent.model = out.model ?? c.agent.model;
  c.agent.lastError = out.error ?? null;
  c.history.push({ role: 'user', content: words }, { role: 'assistant', content: out.reply });
  if (c.status !== 'live') return { reply: out.reply, call: P.publicCall(c), ended: true };   // hung up meanwhile

  const r = c.ctx ? await P.response(c.ctx.ref) : null;
  const tags = [
    ...(advice ? [{ label: 'Advice given', value: 'first aid', tone: 'ai' }] : []),
    ...(r?.unit && callerTurns === 0 ? [{ label: c.mode === 'linked' ? 'Already sent' : 'Dispatched', value: `${r.unit}${r.etaSec != null ? ` · ${P.mins(r.etaSec)} min` : ''}`, tone: 'good' }] : []),
  ];
  P.say(c, 'ai', out.reply, { tags });
  // What the caller has said since may make it more urgent: raised at once, and an
  // ambulance sent now if none is assigned yet (a P1 does not wait out a P3's window).
  if (c.ctx) {
    try {
      if (await P.raiseIfWorse(c, c.ctx)) {
        const rNow = await P.response(c.ctx.ref);
        if (!rNow.unit) await (await import('../sim/live.js')).dispatchNow(c.ctx.ref);
      }
    } catch (err) {
      logger.warn({ err: err.message, call: c.id }, '[live-call] priority re-check failed');
    }
  }
  if (out.ended) {
    c.closing = true;
    setTimeout(() => { void end(c.id, null).catch(() => {}); }, 1500).unref?.();
  }
  return { reply: out.reply, call: P.publicCall(c), ended: Boolean(out.ended), engine: out.engine };
}

/** The caller hung up (or the agent closed the call). */
export async function end(id, user) {
  const c = findCall(id, user);
  if (c.status === 'ended') return P.publicCall(c);
  c.partial = null;
  if (c.ctx) {
    await P.end(c, c.ctx);
  } else {
    c.status = 'ended';
    c.endedAt = nowIso();
    c.durationSec = Math.round((Date.parse(c.endedAt) - Date.parse(c.startedAt)) / 1000);
    P.say(c, 'system', `Call ended · ${P.clock(c.durationSec)} · no emergency described`);
    c.handling = [{ ok: true, text: 'Live caller — the call ended before an emergency was described; nothing was dispatched' }];
    P.keep(P.publicCall(c));
    fanout.callUpdate(P.publicCall(c));
  }
  return P.publicCall(c);
}

export function get(id, user) {
  return P.publicCall(findCall(id, user));
}

/**
 * The caller's voice, recorded on the phone → Whisper → their words. `partial`: they are
 * still talking, the dashboard shows what is heard so far; otherwise it is their whole line
 * and the AI answers it (one round trip from the phone: heard + reply).
 * A Whisper failure answers 503 `stt_unavailable`: the phone switches to its own recogniser.
 */
export async function listen(id, user, audio, mime, { partial: interim = false } = {}) {
  const c = findCall(id, user);
  if (c.status !== 'live' || c.closing) throw new AppError('conflict', 409, 'This call has ended');
  c.lastAt = Date.now();
  let heard;
  try {
    heard = await transcribe(audio, mime, c.chosenLang ?? c.lang);
  } catch (err) {
    if (err instanceof VoiceError) {
      logger.warn({ call: c.id, kind: err.kind, err: err.message.slice(0, 200) }, '[live-call] speech-to-text failed');
      throw new AppError('stt_unavailable', 503, 'Speech recognition is unavailable — the phone will listen itself');
    }
    throw err;
  }
  // The caller simply started speaking another language: the line follows them.
  // An Indian-accented English line guessed as "hi" is still written in Latin letters: the
  // call stays English. The next line is judged on its own, so nothing is locked in.
  const SCRIPT = { ar: /[\u0600-\u06FF]/, hi: /[\u0900-\u097F]/, en: /^[^\u0600-\u06FF\u0900-\u097F]*$/ };
  if (heard.language && heard.language !== c.lang && heard.text.length > 6 && SCRIPT[heard.language]?.test(heard.text)) {
    c.lang = heard.language;
    c.caller.language = heard.language === 'ar' ? 'Arabic' : heard.language === 'hi' ? 'Hindi' : 'English';
  }
  if (interim) {
    if (heard.text) partial(id, user, heard.text);
    return { heard: heard.text, lang: c.lang, partial: true };
  }
  if (!heard.text) {
    c.partial = null;
    fanout.callUpdate(P.publicCall(c));
    return { heard: '', lang: c.lang, reply: null, call: P.publicCall(c), ended: false };
  }
  const out = await turn(id, user, heard.text);
  return { heard: normaliseHeard(heard.text), lang: c.lang, sttMs: heard.ms, ...out };
}

/** The AI's line as audio in the server's voice, or null: the phone speaks it itself. */
export async function speech(id, user, text) {
  const c = findCall(id, user);
  return synthesize(text, c.lang);
}

export const status = () => ({ ...agentStatus(), voice: voiceStatus() });

const sweep = setInterval(() => {
  for (const c of P.all()) {
    if (c.live && c.status === 'live' && Date.now() - c.lastAt > LIVE_IDLE_MS) void end(c.id, null).catch(() => {});
  }
}, 30_000);
sweep.unref?.();

/** For the tests: the line readers. */
export const _lines = { GOODBYE, CREW_HERE_OR_BYE, ALL_CLEAR, describesEmergency };
