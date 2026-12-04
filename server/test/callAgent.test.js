/**
 * The live 998 agent's deterministic edges (services/callAgent.js): what the caller's words
 * tell the triage, which provider a key belongs to, and the reply as the phone will say it.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractFacts, spoken } from '../services/callAgent.js';

test('a denied bleeding is read as a denial, not as heavy bleeding', () => {
  assert.equal(extractFacts('There is no heavy bleeding, but he hit his head').heavyBleeding, false);
  assert.equal(extractFacts('not much blood').heavyBleeding, false);
  assert.equal(extractFacts('he is bleeding heavily').heavyBleeding, true);
  assert.equal(extractFacts('blood everywhere').heavyBleeding, true);
});

test('the caller\'s fall, consciousness and breathing are read from plain words', () => {
  const f = extractFacts('Someone fell down near the stand, he is not responding');
  assert.equal(f.what, 'fall');
  assert.equal(f.unresponsive, true);
  assert.equal(extractFacts('she is not breathing').notBreathing, true);
  assert.equal(extractFacts('yes he is breathing').breathing, true);
});

test('a tool call the model wrote into its words is never read out', () => {
  assert.equal(spoken('Is he breathing?recordcallerfacts({"breathingNormally":null})'), 'Is he breathing?');
  assert.equal(spoken('About four minutes away.Is there any bleeding?record_caller_facts({"heavyBleeding":null})'), 'About four minutes away. Is there any bleeding?');
});

test('the reply is made speakable: no markdown, no typographic dashes, no incident codes', () => {
  assert.equal(spoken('**Medic 52** is near — stay with him.'), 'Medic 52 is near, stay with him.');
  assert.equal(spoken('A camera‑detected fall'), 'A camera-detected fall');
  assert.match(spoken('INC-261204-0053 is open'), /^this incident is open$/);
});
