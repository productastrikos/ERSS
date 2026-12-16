/**
 * The callers — what they say, where the handset was, and when it rang.
 *
 * STIMULUS ONLY (docs/10 rule 1), like the camera scenarios beside it. A script holds the
 * CALLER'S side of a 999 call and the protocol questions the AI call-taker puts to them. It
 * does not hold the AI's decisions: the priority comes from engines/callTriage.js reading the
 * caller's answers, the match against open incidents from engines/secondReport.js, the
 * ambulance and its ETA from the live dispatch. Change a caller's answer here and the
 * priority the AI decides changes with it.
 *
 * `gives` is what an answer tells the platform (read by engines/callTriage.js). Nothing the
 * caller does not say is assumed.
 *
 *   COLLISION_WITNESS   a passing motorist rings in a crash a camera has already raised
 *                       → the AI links it to the open incident; no second incident, no
 *                       second ambulance
 *   COLLAPSE_BYSTANDER  a passer-by rings in a man who has collapsed — no camera saw it
 *                       → the AI opens the incident, decides P1 from the answers, sends the
 *                       team and coaches CPR until it arrives
 */

/**
 * @typedef {object} CallScript
 * @property {string} id
 * @property {{ number: string, language: string, offsetM?: number, bearingDeg?: number }} caller
 * @property {{ lng: number, lat: number, name: string }} [location]  where the handset is, when no incident is open (intake)
 * @property {Array<{ ask?: string, say: string, gives?: Record<string, unknown>, decide?: boolean }>} turns
 * @property {string} closing
 */

/** @type {CallScript} */
export const COLLISION_WITNESS = {
  id: 'collision_witness',
  caller: { number: '+971 50 ••• 4821', language: 'English', offsetM: 38, bearingDeg: 70 },
  turns: [
    { say: "There's been a crash — two cars, right across the lanes! Please send an ambulance!", gives: { what: 'collision', vehicles: 2 } },
    { ask: 'Is anyone trapped in a vehicle?', say: "Yes — the driver of the white car, he's stuck. He's talking, but he can't get out. And I can smell petrol.", gives: { trapped: 1, fuel: true } },
    { ask: 'Is anyone not breathing, unconscious or bleeding heavily?', say: "The other driver is out, sitting on the road holding his head. I can't see any heavy bleeding.", gives: { injured: 1, heavyBleeding: false } },
  ],
  closing: "Okay — my hazards are on and I'm staying well back. Thank you.",
};

/** @type {CallScript} */
export const COLLAPSE_BYSTANDER = {
  id: 'collapse_bystander',
  caller: { number: '+971 55 ••• 2096', language: 'English' },
  // 39 Street, Silicon Oasis — the site the driver-collapsed scenario uses (demoScenarios DEMO-3),
  // Medic 22's by road.
  location: { lng: 55.37283, lat: 25.12185, name: '39 Street — Dubai Silicon Oasis' },
  turns: [
    { say: 'A man just collapsed on the pavement by the bus stop! He is lying there — I do not know what to do!', gives: { what: 'collapse', patients: 1 } },
    { ask: 'Stay calm, I am here to help. Is he awake — does he answer if you shout to him or squeeze his shoulders?', say: 'No… nothing. He is not answering me at all.', gives: { unresponsive: true } },
    { ask: 'Is he breathing normally? Watch his chest for ten seconds.', say: 'He is making a strange gasping noise… it is not like normal breathing.', gives: { notBreathing: true }, decide: true },
    { ask: 'Kneel beside him on his back on the ground. Put the heel of one hand on the centre of his chest, the other hand on top, arms straight. Push down hard and fast — about twice a second. I will count with you: one, two, three, four.', say: "Okay, I'm pushing — is this right? It's so hard!" },
  ],
  closing: "Okay, I won't stop. A man is running over with a defibrillator from the shop.",
  keepGoing: 'Keep pushing, do not stop until the crew takes over. If the defibrillator arrives, switch it on and follow its voice',
};

/**
 * A passer-by finds the man the park camera has already raised (demoScenarios DEMO-8).
 * The AI links the call to the open incident; the caller's answers ("not breathing
 * normally") are put to the same triage and checked against the priority already set.
 * @type {CallScript}
 */
export const PLAZA_COLLAPSE_WITNESS = {
  id: 'plaza_collapse_witness',
  caller: { number: '+971 52 ••• 6613', language: 'English', offsetM: 30, bearingDeg: 150 },
  turns: [
    { say: "A man just collapsed in Silicon Oasis Park, by the playground — he held his chest and went down! People are standing around him, he isn't moving!", gives: { what: 'collapse', patients: 1 } },
    { ask: 'Is he awake — does he answer if you shout to him or tap his shoulders?', say: "No… I'm tapping him, nothing. His eyes are half open.", gives: { unresponsive: true } },
    { ask: 'Is he breathing normally? Look at his chest for ten seconds.', say: "His chest is moving a little… but it's not normal, it's like gasping.", gives: { notBreathing: true } },
  ],
  closing: "Okay. The park security guard is bringing a defibrillator and asking people to step back. I'm staying with him.",
};

export const CALL_SCRIPTS = { collision_witness: COLLISION_WITNESS, collapse_bystander: COLLAPSE_BYSTANDER, plaza_collapse_witness: PLAZA_COLLAPSE_WITNESS };

/** The script for a call put through to an incident of this kind (the console's rehearsal button). */
export const scriptFor = (kind) => (['cardiac_arrest', 'cardiac', 'medical_general', 'respiratory', 'stroke'].includes(kind) ? COLLISION_WITNESS_FOR_MEDICAL : COLLISION_WITNESS);

/** A medical incident a camera raised: a witness describing the person slumped, not a crash. */
const COLLISION_WITNESS_FOR_MEDICAL = {
  id: 'collapse_witness',
  caller: { number: '+971 50 ••• 7340', language: 'English', offsetM: 25, bearingDeg: 200 },
  turns: [
    { say: 'There is a man slumped over the wheel of a car that has stopped by the kerb. I think something is wrong with him!', gives: { what: 'collapse', patients: 1 } },
    { ask: 'Can you see whether he is awake — does he respond if you knock on the window or call to him?', say: 'No, nothing. He is not moving at all.', gives: { unresponsive: true } },
    { ask: 'Can you see his chest moving — is he breathing normally?', say: "I can't really tell… I don't think so.", gives: { notBreathing: true } },
  ],
  closing: 'Okay, I am staying here by the car until they come. Thank you.',
};
