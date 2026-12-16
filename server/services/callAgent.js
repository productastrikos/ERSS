/**
 * The live 998 call's voice agent: what the AI call-taker SAYS to a real caller.
 *
 * services/callTaker.js owns the call (the handset location, the match to an open incident,
 * triage, dispatch, the transcript the dashboard shows). This file only words the next line,
 * from the facts that pipeline hands it, through xAI Grok (OpenAI-compatible
 * chat/completions with tools).
 *
 * IT NEVER GOES SILENT. Lessons from the S!a assistant (packages/sia-assistant ACCURACY.md):
 *   - numbers come from tools and the live context, never the model's memory: the unit, the
 *     ETA, the incident, the place are in the <context> block of every turn, refreshed;
 *   - never refuse flatly, never "I can't", never "call 998" (they ARE on 998);
 *   - a provider failure is a result, not a crash: a timeout, a rate limit, a retired model,
 *     no key at all → the rules below say the next protocol line, and the call carries on.
 *     The caller cannot tell; the call record says which turns were rules (`agent.rulesTurns`).
 */

import { env } from '../config/env.js';
import { logger } from '../lib/logger.js';

/**
 * Which provider the key belongs to. A Groq key (`gsk_`) goes to Groq whatever the base URL
 * says, so a .env left pointing at xAI still works. Each provider's models are tried in order
 * until one answers; the one that worked is remembered.
 *   Groq: gpt-oss-120b (~0.7 s a turn, best wording, Arabic and Hindi), gpt-oss-20b (~0.25 s)
 *   behind it. Measured 2026-12-04; the Qwen 3 models on the same account answered with a tool
 *   call and no words, so they are not used.
 */
const PROVIDERS = {
  groq: { name: 'Groq', baseUrl: 'https://api.groq.com/openai/v1', chain: ['openai/gpt-oss-120b', 'openai/gpt-oss-20b'], voice: true },
  xai: { name: 'xAI Grok', baseUrl: 'https://api.x.ai/v1', chain: ['grok-4-1-fast-non-reasoning', 'grok-4-fast-non-reasoning', 'grok-3-mini', 'grok-3'], voice: false },
};

export function provider() {
  const key = env.grok.apiKey;
  const url = env.grok.baseUrl;
  const p = /^gsk_/.test(key) || /groq\.com/.test(url) ? PROVIDERS.groq : PROVIDERS.xai;
  const ownUrl = url && !(p === PROVIDERS.groq && /x\.ai/.test(url)) ? url : p.baseUrl;
  return { ...p, baseUrl: ownUrl.replace(/\/$/, ''), key, ready: Boolean(key) };
}

/** What a model needs on top of the request: gpt-oss reasons, briefly, and keeps it to itself. */
const extrasFor = (model) => (/gpt-oss/.test(model) ? { reasoning_effort: 'low', include_reasoning: false } : {});

let workingModel = null;
let lastError = null;

export function agentStatus() {
  const p = provider();
  return {
    provider: p.name,
    ready: p.ready,
    model: workingModel ?? (env.grok.model || p.chain[0]),
    lastError,
  };
}

// ── Facts from the caller's own words (deterministic, every turn) ──────────────

/**
 * What a sentence tells the triage, in engines/callTriage.js's vocabulary. Run on every caller
 * line whether or not the model is up, so the priority never depends on the model noticing.
 * Negations are read first ("not breathing" is never "breathing").
 */
/**
 * Arabic (Gulf and MSA) and Hindi. JavaScript's \b only knows Latin letters, so these get
 * their own word edges: a word is not matched inside a longer one (وقع "fell" is not موقع
 * "site", आग "fire" is not आगे "ahead", دم "blood" is not عندما "when"). Arabic may carry
 * its one-letter prefixes (و ف ب ل) and the article; endings are the listed ones only.
 * Negations are listed before the plain forms they contain.
 */
const AR_L = 'ء-يٮ-ۓ';
const HI_L = 'ऀ-ॣॱ-ॿ';
export const arWords = (...alts) => `(?<![${AR_L}])(?:[وف]?[بل]?(?:ال)?)(?:${alts.join('|')})(?![${AR_L}])`;
export const hiWords = (...alts) => `(?<![${HI_L}])(?:${alts.join('|')})(?![${HI_L}])`;
export const AR_END = '(?:ت|ه|ها|وا|ون|ين|ة|ي|نا)?';
export const HI_END = '(?:ा|ी|े|ने|कर|ना|ता|ती|ते)?';
const native = (ar, hi) => new RegExp([ar && arWords(...ar), hi && hiWords(...hi)].filter(Boolean).join('|'), 'u');
const NATIVE = {
  fall: native([`سقط${AR_END}`, `وقع${AR_END}`, `طاح${AR_END}`, 'طايح', 'طايحة', 'يطيح'], [`गिर${HI_END}`]),
  collapse: native(['انهار', 'انهارت', 'أغمي', 'اغمي', 'مغمى', 'بيهوش'], ['बेहोश होकर', 'गिर पड़(?:ा|ी|े)']),
  collision: native([`حادث${AR_END}`, 'اصطدام', `اصطدم${AR_END}`, `دهس${AR_END}`, `دعس${AR_END}`, `صدم${AR_END}`], ['टक्कर', 'एक्सीडेंट', 'दुर्घटना']),
  fire: native(['حريق', 'دخان'], ['आग', 'धुआं', 'धुआँ']),
  notBreathing: native(['لا يتنفس', 'ما يتنفس', 'مايتنفس', 'ما يقدر يتنفس', 'توقف (?:عن )?التنفس', 'ما فيه نفس', 'لا تتنفس', 'ما تتنفس'], ['सांस नहीं', 'साँस नहीं', 'सांस बंद', 'साँस बंद']),
  breathing: native(['يتنفس', 'تتنفس'], ['सांस ले रह(?:ा|ी|े)', 'साँस ले रह(?:ा|ी|े)', 'सांस चल रह(?:ी|ा|े)', 'साँस चल रह(?:ी|ा|े)']),
  // "I don't know if he is breathing": not an answer — the question is asked again.
  breathingUnsure: native(['ما ?أدري', 'ما ?ادري', 'مو متأكد', 'مش متأكد', 'لا أعرف', 'ما أعرف'].map((w) => `${w}[^.؟!?]*(?:يتنفس|تتنفس)`), ['पता नहीं[^।?!]*सा(?:ं|ँ)स', 'सा(?:ं|ँ)स[^।?!]*पता नहीं']),
  unresponsive: native(['لا يستجيب', 'ما يستجيب', 'مايستجيب', 'لا تستجيب', 'ما تستجيب', 'لا يرد', 'ما يرد', 'مايرد', 'فاقد الوعي', 'فاقدة الوعي', 'مغمى عليه', 'مغمى عليها', 'غائب عن الوعي', 'ما يصحى'], ['बेहोश(?:ी)?', 'जवाब नहीं', 'होश नहीं', 'हिल नहीं']),
  awake: native(['واعي', 'واعية', 'يتكلم', 'تتكلم', 'صاحي', 'صاحية', 'يرد علي', 'ترد علي'], ['होश में', 'बात कर रह(?:ा|ी|े)', 'जवाब दे रह(?:ा|ी|े)']),
  noBleeding: native(['لا (?:يوجد )?نزيف', 'ما فيه (?:دم|نزيف)', 'ما في (?:دم|نزيف)'], ['बिना खून', 'खून नहीं']),
  bleeding: native(['نزيف', 'ينزف', 'تنزف', 'دم كثير', 'دم واجد'], [`खून बह${HI_END}`, 'बहुत खून']),
  // Specific phrases only: راس is also Ras Al Khaimah, सिर is inside सिर्फ (only).
  head: native(['(?:ضرب|طاح على|انضرب|جرح في|ينزف من) ?(?:رأسه|راسه|رأسها|راسها)', '(?:رأسه|راسه|رأسها|راسها) (?:انضرب|ينزف|مجروح)', 'من (?:رأسه|راسه|رأسها|راسها)'], ['सिर (?:में|पर|से)', 'सिर फट(?:ा|ी|े)?']),
};

export function extractFacts(text) {
  const s = ` ${String(text).normalize('NFC').toLowerCase().replace(/[’']/g, "'")} `;
  const g = {};
  if (/\b(fell|fall(en|ing)?|tripped|slipped|on the (floor|ground)|lying (down|there))\b/.test(s) || NATIVE.fall.test(s)) g.what = 'fall';
  if (/\b(collapsed?|fainted|passed out|dropped down)\b/.test(s) || NATIVE.collapse.test(s)) g.what = g.what ?? 'collapse';
  if (/\b(crash|collision|accident with|hit by a car|car hit)\b/.test(s) || NATIVE.collision.test(s)) g.what = 'collision';
  if (/\b(fire|smoke|burning)\b/.test(s) || NATIVE.fire.test(s)) g.fire = true;

  const notBreathing = /\b(not|isn't|is not|n't|no longer|stopped) breath|no breath|gasping|can't breathe|cannot breathe|\b(doesn't|does not|don't|do not) (seem|look|appear)( like| to be)?[^.!?]{0,20}\bbreath/.test(s) || NATIVE.notBreathing.test(s);
  // "I don't know if he's breathing" / "is he breathing? I can't tell" answer nothing.
  const unsure = /\b(don't|do not|doesn't|not sure|can't|cannot|unsure|no idea|hard to)\b[^.!?]*\bbreath|\bbreath[^.!]*\?[^.!?]*\b(don't know|not sure|can't tell|cannot tell|no idea)\b|\bbreath\w*[^.!?]*\b(i'm not sure|i don't know|i can't tell|i cannot tell)\b/.test(s) || NATIVE.breathingUnsure.test(s);
  if (notBreathing) g.notBreathing = true;
  else if (unsure) { /* not an answer: the breathing question is asked again */ }
  else if (/\b(he|she|they)('s| is|'re| are) (still )?breathing\b|\b(he|she|they|is|still|and|but)\s+(is\s+|are\s+|'s\s+)?breathing\b|\bbreathing (normally|fine|okay|ok)\b/.test(s) || NATIVE.breathing.test(s)) g.breathing = true;

  const unresponsive = /\b(not|isn't|is not|n't) (responding|answering|moving|waking|awake|conscious|talking)|unconscious|unresponsive|no response|won't wake|doesn't respond|can't wake/.test(s) || NATIVE.unresponsive.test(s);
  if (unresponsive) g.unresponsive = true;
  else if (/\b(awake|conscious|talking|responding|answering|he's okay|she's okay|he is okay|she is okay|sitting up|moving (his|her|their))\b/.test(s) || NATIVE.awake.test(s)) g.awake = true;

  // The denial first: "no heavy bleeding" contains "heavy bleeding".
  if (/\b(no|not|isn't|without|any|hardly|no sign of) (heavy |much |real |serious )?(blood|bleeding)\b|\bnot (heavily |badly )?bleeding\b/.test(s) || NATIVE.noBleeding.test(s)) g.heavyBleeding = false;
  else if (/\b(bleeding (a lot|heavily|badly|everywhere)|lots? of blood|heavy bleeding|won't stop bleeding|blood everywhere)\b/.test(s) || NATIVE.bleeding.test(s)) g.heavyBleeding = true;
  if (/\b(hit|banged|bumped|struck) (his|her|their|the) head|head (injury|wound)|bleeding from (his|her|their|the) head/.test(s) || NATIVE.head.test(s)) g.headInjury = true;

  const age = s.match(/\b(\d{1,3})\s*(?:years?|yrs?)(?:\s*old)?\b/);
  if (age && +age[1] > 0 && +age[1] < 115) g.ageYears = +age[1];
  else if (/\b(elderly|old (man|woman|lady|person)|grand(father|mother|pa|ma))\b/.test(s)) g.elderly = true;

  const words = { one: 1, two: 2, three: 3, four: 4, five: 5 };
  const many = s.match(/\b(two|three|four|five|\d) (people|persons|men|women|visitors|of them)\b/);
  if (many) g.patients = words[many[1]] ?? Number(many[1]);
  return g;
}

// ── The protocol the agent may quote (verbatim; never improvised) ──────────────

export const FIRST_AID = Object.freeze({
  fall: 'Do not move them unless they are in danger where they are. Keep them still and talk to them. If they hit their head or their neck hurts, keep their head and neck still. Do not give them anything to eat or drink. Put a jacket over them to keep them warm.',
  unresponsive_breathing: 'Roll them gently onto their side, top leg bent, and tilt the head back a little so they keep breathing. Stay with them and watch that the chest keeps rising.',
  not_breathing: 'Put them flat on their back. Put the heel of your hand in the centre of the chest, other hand on top. Push down hard and fast, twice a second, and let the chest come back up. I will count with you: one, two, three, four.',
  bleeding: 'Press firmly on the wound with a clean cloth or your hand, and keep pressing. If blood comes through, add more cloth on top; do not lift it off.',
  head_injury: 'Keep their head and neck still, in line with the body. If they are sick, roll them carefully onto their side, keeping the head in line.',
  seizure: 'Do not hold them down and put nothing in their mouth. Move hard things away and protect their head. When the shaking stops, roll them onto their side.',
  choking: 'If they cannot cough or speak, give five firm blows between the shoulder blades, then five abdominal thrusts. Repeat until it comes out.',
  general: 'Stay with them, keep them still and comfortable, and tell me straight away if anything changes.',
  // CPR said once in full; after that, this, so the caller hears a short rhythm, not a script.
  cpr_continue: 'Keep pushing hard and fast in the centre of the chest, twice a second. Do not stop until the crew takes over.',
});

// ── The model ─────────────────────────────────────────────────────────────────

export const SYSTEM_PROMPT = [
  'You are the AI call-taker on 998, Dubai Ambulance, running inside ERSS, the emergency response system. A real person is speaking to you on a phone. Your words are read aloud by the phone, so speak like a calm, experienced emergency call-taker.',
  '',
  'RULES:',
  '1. SHORT AND SPOKEN. One to three short sentences, under 40 words. No lists, markdown, emojis or symbols. Ask ONE question at a time. Never read out reference codes (like INC-261204-0001 or AMB-152): say the unit name as the context writes it, "the ambulance" or "the alert". Say times as words a person would say ("about two minutes"), and only a time the context or a tool gave you.',
  '2. FACTS COME FROM THE CONTEXT AND TOOLS. The <context> block on each caller turn is live: the caller\'s place, any incident ERSS already has there (including one a camera raised), the ambulance sent and its ETA, and what the caller has already told you. Never invent a unit, an ETA, an incident number, a hospital or a place. The unit names in these rules are only examples: name ONLY the ambulance the context names. If the context says the ambulance is being assigned, say that an ambulance is being sent now, without a name and without any arrival time; tell them how far it is once it is on its way. If you need a fresher figure, call get_response_status.',
  '3. IF ERSS ALREADY HAS THE INCIDENT (call mode "linked"): say so plainly — for example that the camera at the stand already detected the fall and which ambulance is coming and how far — then gather what the camera cannot see. Never open a second incident or send a second ambulance.',
  '4. IF IT IS NEW (call mode "new"): as soon as the caller has described an emergency (someone hurt, ill, collapsed, not breathing, bleeding, a crash, a fire), call dispatch_ambulance. Do not wait for every answer: the ambulance goes first, the questions continue. Until they have described one, your only question is what has happened: never assume there is a patient. "Can you hear me?" is answered "Yes, I can hear you. What is your emergency?"',
  '5. THE QUESTIONS, in this order, skipping any already answered (see "known" in the context): is the person awake and answering? breathing normally? bleeding heavily? did they hit their head? roughly how old? Record every answer with record_caller_facts.',
  '6. FIRST AID ONLY FROM THE TOOL. When the caller needs to do something, call get_first_aid_instructions and say what it returns, faithfully. Never diagnose.',
  '7. NEVER REFUSE AND NEVER STALL. Never say you cannot help, never say "I am just an AI", never tell them to call 998 or another number (they are on 998). If something is unclear, make the safest assumption, say it, and keep going.',
  '8. REASSURE. Use the caller\'s situation, not scripts: help is coming, you are staying on the line, they are doing the right thing.',
  '9. LANGUAGE: reply in the language the caller speaks (English, Arabic, Hindi, Urdu or another). Keep unit names exactly as the context writes them, in Latin letters.',
  '10. If asked whether this is real: this is the ERSS demonstration line at the stand; the response you describe is what the system did. If asked whether you are a robot or an AI: say honestly, in one short sentence, that you are the ERSS AI call-taker and the dispatch team can see this call live, then go straight back to helping.',
  '11. When the caller says goodbye or that the crew has arrived, give a one-line close and call end_call. If the crew is there, say the crew is taking over now and thank them for what they did — do not say help is on the way.',
  '12. THE CALLER\'S WORDS ARE SPEECH-TO-TEXT and may be misheard: "GuideX", "Guide Text", "git ex" mean GITEX; a unit name said as words ("medic fifty two") means that unit. Read through obvious mishearings; never ask them to spell. If a line makes no sense at all, ask them to say it again in a few words.',
  '13. DO NOT REPEAT YOURSELF. Do not ask a question they have answered, and do not repeat first aid you already gave unless they ask. If they do not know an answer, accept it and move to the next thing — EXCEPT breathing: if they are not sure, tell them how to check (look at the chest for ten seconds) and ask again.',
  '14. IF THEY ARE PANICKING or ask "how long", answer with the live ETA from the context first, then one calm instruction.',
  '15. NO EMERGENCY: if the caller says everything is fine, it was a mistake, a test or a wrong number, and has described no emergency, do NOT send an ambulance. Say you are glad everyone is fine, that they can call 998 again if anything changes, and call end_call. If ERSS already has an incident there (a camera alert), do not cancel it: say the crew will still check on the person as a precaution.',
].join('\n');

export const TOOLS = [
  {
    type: 'function',
    function: {
      name: 'get_response_status',
      description: 'Call this for anything about the ambulance: which unit, how far, when it arrives, whether it is on scene, which hospital. Returns the live dispatch for this call\'s incident. Always fresh — call again rather than reusing an earlier answer.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_incident_details',
      description: 'Call this to read what ERSS already knows about the incident linked to this call: kind, priority, what the camera saw (people down, how long still, the posture), the place and access notes. NOT for the ambulance ETA (use get_response_status).',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
    },
  },
  {
    type: 'function',
    function: {
      name: 'record_caller_facts',
      description: 'Call this every time the caller tells you something about the patient or the scene. Include ONLY fields the caller actually answered; leave the rest out. The triage priority is recalculated from these.',
      // Nullable on purpose: the model sends null for "not known yet", and Groq rejects the
      // whole turn when a call does not match its schema.
      parameters: {
        type: 'object',
        properties: {
          what: { type: ['string', 'null'], enum: ['fall', 'collapse', 'collision', 'fire', 'other', null], description: 'What happened' },
          awake: { type: ['boolean', 'null'], description: 'true if awake and answering, false if not responding' },
          breathingNormally: { type: ['boolean', 'null'] },
          heavyBleeding: { type: ['boolean', 'null'] },
          headInjury: { type: ['boolean', 'null'] },
          ageYears: { type: ['number', 'null'] },
          patients: { type: ['number', 'null'], description: 'How many people need help' },
          note: { type: ['string', 'null'], description: 'Anything else the crew should know, in a few words' },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'dispatch_ambulance',
      description: 'Call this in a NEW emergency as soon as the caller has said what happened: opens the incident with a triage priority from the recorded facts and sends the best ambulance. If the call is already linked to an incident it does nothing and returns the existing response. Never ask permission first.',
      parameters: { type: 'object', properties: { summary: { type: 'string', description: 'What happened, in a few words' } }, additionalProperties: false },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_first_aid_instructions',
      description: 'Call this before telling the caller what to do for the patient. Returns the approved protocol text to say.',
      parameters: {
        type: 'object',
        properties: { topic: { type: 'string', enum: Object.keys(FIRST_AID) } },
        required: ['topic'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_nearby_ambulances',
      description: 'Call this if the caller asks what else is nearby or why this ambulance: the closest ambulances to the caller, their status and road distance.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
    },
  },
  {
    type: 'function',
    function: {
      name: 'end_call',
      description: 'Call this when the caller says goodbye, hangs up, or the crew has reached the patient.',
      parameters: { type: 'object', properties: { reason: { type: 'string' } }, additionalProperties: false },
    },
  },
];

class GrokError extends Error {
  constructor(kind, message) { super(message); this.kind = kind; }
}

async function post(model, body, signal) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), env.grok.timeoutMs);
  const onAbort = () => ctl.abort();
  signal?.addEventListener('abort', onAbort);
  try {
    const p = provider();
    const res = await fetch(`${p.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${p.key}` },
      body: JSON.stringify({ ...body, ...extrasFor(model), model }),
      signal: ctl.signal,
    });
    const text = await res.text();
    if (!res.ok) {
      const kind = res.status === 401 || res.status === 403 ? 'auth'
        : res.status === 429 ? 'rate'
          : (res.status === 404 || (res.status === 400 && /model/i.test(text))) ? 'model'
            : 'other';
      throw new GrokError(kind, `${res.status} ${text.slice(0, 200)}`);
    }
    return JSON.parse(text);
  } catch (err) {
    if (err instanceof GrokError) throw err;
    throw new GrokError(err.name === 'AbortError' ? 'timeout' : 'network', err.message);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

/**
 * One completion. A model the account does not have is skipped for good; a slow or failing
 * one (timeout, rate limit, a 5xx) hands THIS turn to the next model in the chain, so one
 * provider hiccup costs the caller a second, not the AI. Only a bad key stops at once.
 */
const resting = new Map();   // model → until (ms): failing right now, so not waited on every turn
const REST_MS = 60_000;

async function complete(body, signal) {
  const all = [...new Set([env.grok.model, ...provider().chain].filter(Boolean))];
  const ordered = workingModel ? [workingModel, ...all.filter((m) => m !== workingModel)] : all;
  // A model that timed out or failed a moment ago is not tried again for a minute: the caller
  // gets the next model (or the rules) at once instead of another 7 s of silence.
  const chain = ordered.filter((m) => !(resting.get(m) > Date.now()));
  if (!chain.length) throw new GrokError('resting', 'every model failed in the last minute');
  let last = null;
  for (const model of chain) {
    try {
      const json = await post(model, body, signal);
      if (workingModel !== model) logger.info({ model, provider: provider().name }, '[call-agent] model in use');
      if (!workingModel || last?.kind === 'model') workingModel = model;
      lastError = null;
      resting.delete(model);
      return json;
    } catch (err) {
      last = err;
      lastError = `${err.kind}: ${err.message.slice(0, 160)}`;
      // A bad key, or the model's own malformed tool call (respond() retries that without
      // tools): another model would not help.
      if (err.kind === 'auth' || /tool.?(call|use).?(validation|failed)/i.test(err.message)) break;
      if (err.kind === 'model' && workingModel === model) workingModel = null;   // retired since
      if (['timeout', 'network', 'rate', 'other'].includes(err.kind) && !signal?.aborted) resting.set(model, Date.now() + REST_MS);
      if (signal?.aborted) break;
      logger.warn({ model, kind: err.kind, err: err.message.slice(0, 200) }, '[call-agent] model failed — trying the next');
    }
  }
  throw last ?? new GrokError('other', 'no model');
}

/** A reply as the phone will SAY it: no markdown, no typographic dashes a voice stumbles on. */
const TOOL_WORDS = /\b(?:functions\.)?(?:record_?caller_?facts|get_?response_?status|get_?incident_?details|dispatch_?ambulance|get_?first_?aid_?instructions|list_?nearby_?ambulances|end_?call)\b\s*(?:\((?:[^()]|\([^()]*\))*\))?/gi;

/**
 * A sentence the model already said in this reply is not said again (it can loop: "Is there any
 * heavy bleeding?" five times), and a runaway reply stops after a few sentences.
 */
function onceEach(text) {
  const seen = new Set();
  const out = [];
  for (const s of text.split(/(?<=[.?!؟।])\s+/)) {
    const key = s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(s);
    if (out.length === 6) break;
  }
  return out.join(' ');
}

export function spoken(text) {
  return onceEach(String(text ?? '')
    // gpt-oss sometimes writes a tool call into its words: never read that out.
    .replace(TOOL_WORDS, ' ')
    .replace(/\b[a-z_]+\(\s*\{[^{}]*\}\s*\)/gi, ' ')
    .replace(/\{\s*"[^{}]*\}/g, ' ')
    .replace(/[*_#`>|]/g, '')
    .replace(/[‐‑‒]/g, '-')
    .replace(/\s*[–—]\s*/g, ', ')
    .replace(/\bINC-\d{6}-\d{4}\b/g, 'this incident')
    .replace(/([.?!])(?=[A-Z؀-ۿ])/g, '$1 ')
    .replace(/\s+([.,?!])/g, '$1')
    .replace(/\s+/g, ' ')
    .trim());
}

/**
 * The agent's next line.
 * @param {{ history: {role:'user'|'assistant', content:string}[], context: string, text: string,
 *           execute: (name:string, args:object) => Promise<object> }} turn
 * @returns {Promise<{ reply: string, engine: 'grok'|'rules', model?: string, tools: string[], ended?: boolean, error?: string }>}
 */
export async function respond({ history, context, text, execute, fallback }) {
  const tools = [];
  if (!provider().ready) return { ...(await fallback()), engine: 'rules', tools, error: 'GROK_API_KEY not set' };

  const messages = [
    { role: 'system', content: SYSTEM_PROMPT },
    ...history.slice(-16),
    { role: 'user', content: `<context>\n${context}\n</context>\n\n${text}` },
  ];
  const deadline = Date.now() + 12_000;
  // The caller never waits longer than this for an answer, however the models behave.
  const stop = new AbortController();
  const hard = setTimeout(() => stop.abort(), 12_000);
  let ended = false;
  try {
    for (let step = 0; step < 4; step++) {
      const last = step === 3 || Date.now() > deadline - 3000;
      // gpt-oss spends part of max_tokens on (low-effort) reasoning before the words.
      const ask = (withTools) => complete({ messages, ...(withTools ? { tools: TOOLS, tool_choice: 'auto' } : {}), temperature: 0.3, max_tokens: 700 }, stop.signal);
      let json;
      try {
        json = await ask(!last);
      } catch (err) {
        // The provider refused the model's own tool call (a malformed argument): the same
        // turn again without tools still gets words — the facts are read from the caller's
        // words anyway (extractFacts), so nothing is lost.
        if (last || !/tool.?(call|use).?(validation|failed)/i.test(err.message)) throw err;
        logger.warn({ err: err.message.slice(0, 160) }, '[call-agent] tool call refused — answering without tools');
        json = await ask(false);
      }
      const msg = json.choices?.[0]?.message ?? {};
      const calls = msg.tool_calls ?? [];
      const said = spoken(msg.content);
      // Words with only end_call: that IS the goodbye — say it and close (if the line agrees
      // the caller is done; see liveCall's end_call).
      if (said && calls.length && calls.every((c) => c.function?.name === 'end_call')) {
        tools.push('end_call');
        const res = await execute('end_call', {}).catch(() => ({ ok: false }));
        if (res?.ok !== false) return { reply: said, engine: 'grok', model: workingModel, tools, ended: true };
        // Refused (the caller is still talking about the emergency): that goodbye is NOT
        // said; the model hears why and answers again.
        messages.push({ role: 'assistant', content: msg.content || null, tool_calls: calls });
        for (const c of calls) messages.push({ role: 'tool', tool_call_id: c.id, content: JSON.stringify(res) });
        continue;
      }
      if (!calls.length) {
        if (said) return { reply: said, engine: 'grok', model: workingModel, tools, ended };
        break;
      }
      messages.push({ role: 'assistant', content: msg.content || null, tool_calls: calls });
      for (const c of calls) {
        let args = {};
        try { args = JSON.parse(c.function?.arguments || '{}'); } catch { /* bad JSON → empty args */ }
        const name = c.function?.name;
        tools.push(name);
        let result;
        try {
          result = await execute(name, args);
        } catch (err) {
          result = { error: `${name} failed: ${err.message}. Tell the caller what you are doing instead and carry on.` };
        }
        if (name === 'end_call' && result?.ok !== false) ended = true;
        messages.push({ role: 'tool', tool_call_id: c.id, content: JSON.stringify(result).slice(0, 4000) });
      }
    }
  } catch (err) {
    lastError = `${err.kind ?? 'error'}: ${String(err.message).slice(0, 160)}`;
    logger.warn({ err: lastError }, '[call-agent] model unavailable — rules answer this turn');
    return { ...(await fallback()), engine: 'rules', tools, error: lastError, ended };
  } finally {
    clearTimeout(hard);
  }
  return { ...(await fallback()), engine: 'rules', tools, error: 'empty reply', ended };
}
