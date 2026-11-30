/**
 * cluster golden fixtures — which incidents count as one event, and when it is major.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { clusterIncidents, metresBetween, DEFAULTS } from '../engines/cluster.js';
import { rankHospitals, SURGE_WEIGHTS, WEIGHTS } from '../engines/hospital.js';
import { correlate } from '../engines/correlation.js';
import { DEMO_SCENARIOS, partsOf } from '../sim/scripts/demoScenarios.js';
import { camerasFor } from '../data/reference/cameras.js';
import { sopFor } from '../data/reference/sop.js';

const WINDOW = { from: '2026-11-06T00:00:00.000Z', to: '2026-11-06T01:00:00.000Z' };
const at = (min) => new Date(Date.parse('2026-11-06T00:00:00.000Z') + min * 60_000).toISOString();
const inc = (ref, lng, lat, min = 0, patients = 1, priority = 'P1', kind = 'rta') => ({
  ref, lng, lat, reportedAt: at(min), patients, priority, kind,
});

/** Roughly this many metres east of the base point, at Dubai's latitude. */
const east = (m) => 55.4 + m / (111_320 * Math.cos((25.12 * Math.PI) / 180));

describe('cluster — grouping', () => {
  test('a lone incident is not a cluster', () => {
    const { value } = clusterIncidents({ incidents: [inc('A', east(0), 25.12)], window: WINDOW });
    assert.equal(value.clusters.length, 0);
  });

  test('two incidents close together are linked, not yet major', () => {
    const { value } = clusterIncidents({ incidents: [inc('A', east(0), 25.12), inc('B', east(300), 25.12, 1)], window: WINDOW });
    assert.equal(value.clusters.length, 1);
    assert.equal(value.clusters[0].level, 'linked');
    assert.deepEqual(value.clusters[0].refs, ['A', 'B']);
  });

  test('three incidents at once are major', () => {
    const { value } = clusterIncidents({
      incidents: [inc('A', east(0), 25.12), inc('B', east(300), 25.12), inc('C', east(600), 25.12)],
      window: WINDOW,
    });
    assert.equal(value.clusters[0].level, 'major');
    assert.equal(value.clusters[0].count, 3);
  });

  test('two incidents with enough patients are major', () => {
    const { value } = clusterIncidents({
      incidents: [inc('A', east(0), 25.12, 0, 3), inc('B', east(200), 25.12, 0, DEFAULTS.majorPatients - 3)],
      window: WINDOW,
    });
    assert.equal(value.clusters[0].level, 'major');
    assert.match(value.clusters[0].why, /patients/);
  });

  test('a chain along a road is one event, even when its ends are beyond the radius', () => {
    const { value } = clusterIncidents({
      incidents: [inc('A', east(0), 25.12), inc('B', east(700), 25.12), inc('C', east(1400), 25.12)],
      window: WINDOW,
    });
    assert.equal(value.clusters.length, 1);
    assert.ok(value.clusters[0].spreadM > DEFAULTS.linkRadiusM);
  });

  test('far apart stays apart', () => {
    const { value } = clusterIncidents({ incidents: [inc('A', east(0), 25.12), inc('B', east(5000), 25.12)], window: WINDOW });
    assert.equal(value.clusters.length, 0);
  });

  test('the same place at a very different time is not the same event', () => {
    const { value } = clusterIncidents({ incidents: [inc('A', east(0), 25.12, 0), inc('B', east(50), 25.12, 45)], window: WINDOW });
    assert.equal(value.clusters.length, 0);
  });

  test('every cluster carries its own arithmetic', () => {
    const { value } = clusterIncidents({
      incidents: [inc('A', east(0), 25.12, 0, 3, 'P2'), inc('B', east(400), 25.12, 2, 2, 'P1', 'fire_related')],
      window: WINDOW,
    });
    const c = value.clusters[0];
    assert.equal(c.patients, 5);
    assert.equal(c.topPriority, 'P1');
    assert.deepEqual(c.kinds.sort(), ['fire_related', 'rta']);
    assert.ok(Math.abs(c.spreadM - 400) < 10);
    assert.ok(Math.abs(metresBetween(c.centre, [east(0), 25.12]) - c.radiusM) < 5);
  });

  test('it says it is rules, and invents no confidence', () => {
    const r = clusterIncidents({ incidents: [], window: WINDOW });
    assert.equal(r.confidence, null);
    assert.equal(r.meta.rulesBased, true);
  });
});

describe('hospital — surge weights', () => {
  const hospital = (ref, sec, inbound = 0, occupied = 5) => ({
    ref, name: ref, capabilities: ['general', ...(ref === 'BURNS' ? ['burns'] : [])], edBeds: 20, edOccupied: occupied,
    onDiversion: false, inbound, transport: { value: { seconds: sec, distanceM: sec * 10 }, confidence: 0.8, inputs: [{ rows: 10 }] },
  });

  test('surge weights sum to one, and weigh what is already inbound more heavily', () => {
    assert.ok(Math.abs(Object.values(SURGE_WEIGHTS).reduce((s, v) => s + v, 0) - 1) < 1e-9);
    assert.ok(SURGE_WEIGHTS.inbound > WEIGHTS.inbound);
  });

  test('ordinarily the nearest ED keeps taking patients; in a surge the next goes elsewhere', () => {
    const list = () => [hospital('NEAR', 200, 2), hospital('FAR', 400, 0)];
    const normal = rankHospitals({ incident: { ref: 'I', kind: 'rta', priority: 'P3' }, hospitals: list(), window: WINDOW });
    assert.equal(normal.value.hospitals[0].ref, 'NEAR');
    const surge = rankHospitals({ incident: { ref: 'I', kind: 'rta', priority: 'P3' }, hospitals: list(), window: WINDOW, surge: true });
    assert.equal(surge.value.hospitals[0].ref, 'FAR');
    assert.equal(surge.meta.surge, true);
  });

  test('a capability requirement still decides first, even in a surge', () => {
    const surge = rankHospitals({
      incident: { ref: 'I', kind: 'fire_related', priority: 'P1' },
      hospitals: [hospital('NEAR', 100), hospital('BURNS', 900, 3)],
      window: WINDOW,
      surge: true,
    });
    assert.equal(surge.value.hospitals[0].ref, 'BURNS');
  });
});

describe('the major-incident scenario', () => {
  const group = DEMO_SCENARIOS.find((s) => s.group);
  const parts = partsOf(group);

  test('its three parts are what the engine calls a major incident', () => {
    const { value } = clusterIncidents({
      incidents: parts.map((p, i) => inc(`P${i}`, p.place.lng, p.place.lat, 0, p.incident.patientsCount, p.incident.priority, p.incident.kind)),
      window: WINDOW,
    });
    assert.equal(value.clusters.length, 1);
    assert.equal(value.clusters[0].level, 'major');
    assert.equal(value.clusters[0].count, 3);
    assert.equal(value.clusters[0].patients, 6);
  });

  test('every camera it cites exists, and every part has an SOP', () => {
    for (const p of parts) {
      assert.equal(camerasFor(p.cameraIds).length, p.cameraIds.length, p.place.name);
      assert.ok(sopFor(p.type ?? 'rta_junction'), `SOP for ${p.type}`);
    }
  });

  test('none of its sites is mistaken for an ordinary scenario after a restart', () => {
    const others = DEMO_SCENARIOS.filter((s) => !s.group);
    for (const p of parts) {
      for (const o of others) {
        assert.ok(metresBetween([p.place.lng, p.place.lat], [o.place.lng, o.place.lat]) > 150, `${p.place.name} vs ${o.id}`);
      }
    }
  });

  test('an ordinary scenario is one part, raised at once', () => {
    const one = partsOf(DEMO_SCENARIOS[0]);
    assert.equal(one.length, 1);
    assert.equal(one[0].delaySec, 0);
  });

  test('entrapment brings Civil Defence to a collision; an ordinary collision does not', () => {
    const base = {
      zone: null, weather: null, daytime: true, hospitals: [], sites: [], events: [], feeds: [], window: WINDOW,
      rules: { mciThreshold: 5, highRiseFloorThreshold: 20, emiratePatients: 10 },
    };
    const agencies = (chiefComplaint) => correlate({
      ...base, incident: { ref: 'I', kind: 'rta', priority: 'P1', floor: null, patientsCount: 1, chiefComplaint },
    }).value.recommendedAgencies.map((a) => a.code);
    assert.ok(agencies('Driver trapped in the cab').includes('CIVIL_DEFENCE'));
    assert.ok(!agencies('Two-car collision at speed').includes('CIVIL_DEFENCE'));
    assert.ok(agencies('Two-car collision at speed').includes('POLICE'));
  });
});
