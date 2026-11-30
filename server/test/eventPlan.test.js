/** The Events planner — crowd, patients, posts. Pure, so these are golden fixtures. */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { EVENTS, eventByRef } from '../data/reference/events.js';
import { planEvent, onSite, timeline, egressLoad, pickPosts } from '../engines/eventPlan.js';

const nye = eventByRef('EVT-NYE27');
const hotspots = [{ lng: 55.2790, lat: 25.1985, calls: 120, urgent: 60 }, { lng: 55.2700, lat: 25.2020, calls: 80, urgent: 30 }];
const stations = [{ ref: 'STN-1', name: 'Downtown Station', lng: 55.275, lat: 25.198 }];
const hospitals = [{ ref: 'HOS-01', name: 'Rashid Hospital', lng: 55.316, lat: 25.231, edBeds: 64 }];
const plan = (event = nye) => planEvent({ event, hotspots, stations, hospitals, historyCalls: 200 });

describe('eventPlan', () => {
  test('every event in the catalogue plans without error, and never invents a confidence', () => {
    for (const e of EVENTS) {
      const r = plan(e);
      assert.equal(r.confidence, null);
      assert.equal(r.meta.rulesBased, true);
      assert.ok(r.value.phases.every((p) => p.posts.length >= 1), `${e.ref} has a phase with no post`);
    }
  });

  test('the crowd profile interpolates and holds at its ends', () => {
    assert.equal(onSite(nye.profile, -1000), nye.profile[0][1]);
    assert.equal(onSite(nye.profile, 0), 1);
    assert.equal(onSite(nye.profile, 1000), nye.profile.at(-1)[1]);
  });

  test('the fullest slot is at the focus moment, and a dense area reads as level E or F', () => {
    const peak = timeline(nye).reduce((b, s) => (s.people > b.people ? s : b));
    assert.equal(peak.people, nye.attendance);
    assert.ok(peak.zones.some((z) => ['E', 'F'].includes(z.los)));
  });

  test('a narrow metro walkway runs over capacity on the way out; a wide car park does not', () => {
    const x = egressLoad(nye);
    assert.equal(x.find((e) => e.ref === 'X-BKMETRO').exceeded, true);
    assert.equal(x.find((e) => e.ref === 'X-ZABEEL').exceeded, false);
  });

  test('the egress phase moves a post toward the overloaded metro', () => {
    const v = planEvent({ event: nye, hotspots: [], stations, hospitals }).value;
    const egress = v.phases.find((p) => p.key === 'egress');
    assert.ok(egress.posts.some((p) => p.ref === 'S-BKMETRO'));
    assert.ok(v.moves.some((m) => m.to.ref === 'S-BKMETRO'));
  });

  test('the plan covers more demand than the stations alone', () => {
    for (const p of plan().value.phases) assert.ok(p.coveredPct > p.baselinePct, `${p.key}: ${p.coveredPct} vs ${p.baselinePct}`);
  });

  test('greedy cover picks the heaviest site first and never pads with a post that adds nothing', () => {
    const sites = [{ ref: 'A', lng: 55.27, lat: 25.19 }, { ref: 'B', lng: 55.30, lat: 25.19 }];
    const pts = [{ lng: 55.2701, lat: 25.1901, weight: 0.9 }];
    const { chosen, coveredShare } = pickPosts(sites, pts, 2, 400);
    assert.deepEqual(chosen.map((c) => c.ref), ['A']);
    assert.ok(Math.abs(coveredShare - 0.9) < 1e-9);
  });
});
