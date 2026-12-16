/**
 * How the live 998 call reads a caller's line (services/liveCall.js): is it an emergency, an
 * all-clear, a goodbye? A wrong answer here sends an ambulance to nobody, or hangs up on
 * someone doing CPR.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { _lines as L } from '../services/liveCall.js';
import { extractFacts } from '../services/callAgent.js';

test('a denial is not an emergency, in English, Arabic and Hindi', () => {
  for (const s of ['There is no emergency', 'Nobody is hurt', "I don't need an ambulance", "I am fine, I don't need help", 'Can you hear me?',
    'أنا في موقع المعرض، كل شي تمام', 'لا توجد طوارئ', 'عندما وصلت كان بخير', 'مع الخدمة', 'मैं आगे खड़ा हूँ, सब ठीक है']) {
    assert.equal(L.describesEmergency(s), false, s);
  }
  for (const s of ['I need help', 'My friend is hurt', 'He is not hurt but he fell', 'الرجل ينزف دم', 'وقع رجل', 'मुझे मदद चाहिए', 'आग लगी है', 'वह गिर गया']) {
    assert.equal(L.describesEmergency(s), true, s);
  }
});

test('Arabic and Hindi words are not found inside longer words', () => {
  assert.deepEqual(extractFacts('أنا في موقع المعرض'), {});
  assert.deepEqual(extractFacts('मैं आगे खड़ा हूँ'), {});
  assert.deepEqual(extractFacts('मुझे सिर्फ चक्कर आ रहा है'), {});
  assert.equal(extractFacts('وقعت أمي في الحمام').what, 'fall');
});

test('not knowing whether someone breathes is not "breathing"', () => {
  for (const s of ["I don't know if he is breathing", "is he breathing? I can't tell", "I'm not sure he is breathing", 'ما أدري إذا يتنفس', 'पता नहीं सांस ले रहा है या नहीं']) {
    const f = extractFacts(s);
    assert.ok(!f.breathing && !f.notBreathing, s);
  }
  assert.equal(extractFacts("he's breathing").breathing, true);
  assert.equal(extractFacts("he doesn't seem to be breathing").notBreathing, true);
  assert.equal(extractFacts('he does not look like he is breathing').notBreathing, true);
});

test('a goodbye is a goodbye, and nothing else is', () => {
  for (const s of ['Thank you.', 'OK, thank you so much, bye', 'The ambulance is here now, thank you.', 'The paramedics have arrived', 'شكرا', 'وصل الإسعاف']) {
    assert.ok(L.GOODBYE.test(s), s);
  }
  for (const s of ['Thank you, he fell and hit his head', 'No, the ambulance is not here yet', 'When will the ambulance get here?']) {
    assert.ok(!L.GOODBYE.test(s), s);
  }
  // During CPR a thank-you does not end the call; the crew arriving does.
  assert.ok(!L.CREW_HERE_OR_BYE.test('OK, thank you.'));
  assert.ok(!L.CREW_HERE_OR_BYE.test('is the ambulance still coming here?'));
  assert.ok(L.CREW_HERE_OR_BYE.test('The crew has taken over'));
});
