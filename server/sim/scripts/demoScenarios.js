/**
 * The demonstration — three road incidents, each told from start to finish, one at a time.
 *
 * Random placement made poor demonstrations: a point dropped "near" an ambulance and
 * snapped to the nearest road often landed on the wrong carriageway of a divided road or
 * deep in a residential grid, and the crew then drove 3–4× the straight-line distance
 * through a dozen turns to reach it. Nobody watching could tell whether the AI had chosen
 * well, because no sensible driver would have chosen that road.
 *
 * EVERY SITE IS MEDIC 22's. At a stand the room has the paramedic app (RSP-AMB122, Medic 22),
 * the hospital app (HED-04A1, Fakeeh University Hospital) and the citizen app open side by
 * side, and every scenario has to land on those three phones. So every site below is within
 * ~2.5 km of DSO Station, on the side away from the two Silicon Oasis ambulance points, where
 * OSRM puts Medic 22 first by road (2026-12 table from all trial stations, seconds by road):
 *
 *   site                                   Medic 22   next crew
 *   65 Street (collision)                    128 s    Medic 16 218 s
 *   66 Street (pedestrian)                   130 s    Medic 16 221 s
 *   39 Street (driver collapsed / 999 call)  302 s    Medic 16 392 s
 *   82 Street (major incident, first part)   200 s    Medic 16 230 s
 *   Silicon Central, north entrance          277 s    Medic 16 307 s
 *   DSO Residence Block C (79 Street)        257 s    Medic 16 280 s (BLS — a P1 prefers ALS)
 *   Silicon Oasis Park (51 Street)           133 s    Medic 16 157 s
 *
 * Fakeeh is the nearest hospital for all of them and takes trauma and (cath lab) cardiac, so
 * the patients reach the hospital app too. Each pin is ON the road or at the building edge
 * by its access road: the crew pulls up at the kerb nearest the pin (sim/live.js buildPath),
 * so a pin in a car park would only lengthen the drive, never put the ambulance off the road.
 *
 *   1  P1 multi-vehicle collision, 65 Street (DSO, 1 km from the station)
 *   2  P2 pedestrian struck, 66 Street (DSO residential towers)
 *   3  P1 driver collapsed at the wheel, 39 Street (DSO west) — a cardiac arrest needs ALS,
 *      so the BLS crew at AP 95 is ruled out whatever its distance.
 *
 *   4  MAJOR INCIDENT, 82 Street (DSO, towards Silicon Central): three incidents on 670 m of one road within
 *      twelve seconds — a collision with a driver trapped, a vehicle on fire beyond it, and
 *      a shunt in the queue behind. This one breaks "one at a time" on purpose, because the
 *      question it answers is what happens when they do not come one at a time. The platform
 *      links them (engines/cluster.js), sends four ambulances with none double-booked, spreads
 *      the patients across hospitals, and alerts Civil Defence and the Police with one picture.
 *
 * Like every script, this is the STIMULUS only (docs/10 rule 1): what the cameras saw and
 * where. The ambulance, the road, the hospital and every time on screen come from the
 * engines — the narrative above is what they are expected to find, not what they are told.
 */

/** @typedef {{ id: string, title: string, short: string, place: { name: string, lng: number, lat: number, detail: string }, cameraIds: string[], spec: object }} DemoScenario */

import { buildingFor } from '../../data/reference/cameras.js';

const base = (s) => {
  const building = s.place.building ? buildingFor(s.place.building, s.place.roomId) : null;
  const room = building?.rooms.find((r) => r.id === s.place.roomId) ?? null;
  return {
    type: s.type ?? 'rta_junction',
    cameraIds: s.cameraIds,
    place: {
      name: s.place.name, lng: s.place.lng, lat: s.place.lat, detail: s.place.detail,
      floor: room?.floor ?? null, roomName: room?.name ?? null, buildingName: building?.name ?? null,
      ...(building ? { building } : {}),
    },
    evidence: s.evidence,
    corroboration: s.corroboration,
    verdict: s.verdict,
    hold: s.hold ?? null,
    stageMs: s.stageMs ?? null,
    incident: { ...s.incident, lng: s.place.lng, lat: s.place.lat, detectedBy: s.cameraIds[0] },
  };
};

// ═══════════════════════════════════════════════════════════════════════════════
//  A PERSON DOWN — a mall, a home, a park
// ═══════════════════════════════════════════════════════════════════════════════
//
// The same detection as the road, from cameras that are not the RTA's, with one stage more:
// the person must stay down and STILL for ten seconds (`hold.stillSec`) before anything is
// raised. Each clip is ~8 s — walking, hand to chest, down, still — and the console plays it
// once and holds the last frame, so the stillness the engine is counting is the stillness the
// room is watching. `stageMs.sensor` is when, in the clip, the person reaches the floor: the
// count starts there.

/**
 * Ten seconds down and not moving. `downAtSec` is when, in that scenario's 10 s clip, the
 * person reaches the floor (web/public/media): the sensor stage is held until then, so the
 * "No movement" count starts as the room sees them land.
 */
const holdAt = (downAtSec) => ({
  hold: { stillSec: 10, clipSec: 10, downAtSec },
  stageMs: { sensor: Math.round(downAtSec * 1000), validate: 2600, confirm: 2400, alert: 1600 },
});

const MALL = {
  type: 'person_down_mall',
  place: {
    // The north entrance, on its access road off 82 Street: Medic 22's road in is 2.3 km.
    // The middle and the east side of the mall snap into the car park — a 4–5 km loop.
    name: 'Silicon Central — Level 1 concourse', lng: 55.37451, lat: 25.11277,
    detail: 'Adult down on the concourse floor · not moving · nobody with them',
    building: 'SCM', roomId: 'SCM-L1-CONC',
  },
  cameraIds: ['SCM-L1-CAM-14'],
  ...holdAt(6),
  evidence: [
    { label: 'Location', value: 'Silicon Central · Level 1 · north concourse', anomalous: false },
    { label: 'Before the fall', value: 'Stopped walking · hand held to the chest 2 s', anomalous: true },
    { label: 'Posture', value: 'Standing → slumped on the floor in 2 s', anomalous: true },
    { label: 'Person', value: 'Adult, est. 50–60 y', anomalous: false },
    { label: 'Movement since', value: 'None for 10 s', anomalous: true, stage: 'still' },
    { label: 'People within 5 m', value: '0 — nobody attending', anomalous: true, stage: 'still' },
    { label: 'Calls received', value: '0', anomalous: false },
  ],
  corroboration: [
    { source: 'Mall CCTV AI · SCM-L1-CAM-14', result: 'Person down, no movement after the fall' },
    { source: 'Mall people-counting', result: 'Normal footfall on L1 — not a crowd, not a fight' },
    { source: 'Mall security control', result: 'Alarm acknowledged · no patrol within 60 m' },
    { source: '998 call queue', result: 'No call from this cell in the last 10 minutes' },
  ],
  verdict: {
    label: 'Person collapsed — possible cardiac', severity: 'HIGH', confidence: 0.91,
    ruledOut: [
      { label: 'Sat down to rest', answer: false },
      { label: 'Got up again', answer: false },
      { label: 'Hand to chest first', answer: true },
      { label: 'Sudden descent', answer: true },
      { label: 'No movement 10 s', answer: true },
    ],
  },
  incident: {
    kind: 'cardiac', priority: 'P1', patientsCount: 1, floor: 1,
    chiefComplaint: 'Adult collapsed on the mall concourse after holding his chest — not moving',
    accessNote: 'Person collapsed — Silicon Central, Level 1 north concourse · north entrance ambulance bay, service lift 2',
  },
};

const HOME = {
  type: 'person_down_home',
  place: {
    // A ten-storey apartment tower in the residential blocks west of DSO Station (the old pin,
    // 55.38287 25.12170, was an empty plot). The name is the scenario's own, not the tower's:
    // the emergency is invented, so it is not pinned on a real building's name.
    name: 'DSO Residence Block C — apt 704', lng: 55.37677, lat: 25.12339,
    detail: 'Resident down in the living room · lives alone · not moving',
    building: 'DSO-RC', roomId: 'DSO-RC-704-LIV',
  },
  cameraIds: ['HOME-TH-0704'],
  ...holdAt(6),
  evidence: [
    { label: 'Location', value: 'Apt 704, floor 7 · living room', anomalous: false },
    { label: 'Heat signatures', value: '1 person in the flat', anomalous: false },
    { label: 'Before the fall', value: 'Stopped, hand to the chest, swayed', anomalous: true },
    { label: 'Posture', value: 'Upright → on the floor in 1.6 s', anomalous: true },
    { label: 'Movement since', value: 'None for 10 s', anomalous: true, stage: 'still' },
    { label: 'Floor under the body', value: 'Warming — lying in one place', anomalous: true, stage: 'still' },
    { label: 'Calls received', value: '0', anomalous: false },
  ],
  corroboration: [
    { source: 'Thermal sensor AI · HOME-TH-0704', result: 'Fall, then no movement' },
    { source: 'Bedroom sensor', result: 'Nobody else in the flat' },
    { source: 'Door contact', result: 'Front door not opened in 2 h 10 min' },
    { source: 'Home-care programme record', result: '74 y, lives alone · hypertension · on blood thinners' },
  ],
  verdict: {
    label: 'Resident fallen at home, not getting up', severity: 'HIGH', confidence: 0.9,
    ruledOut: [
      { label: 'Lying on the sofa or bed', answer: false },
      { label: 'Pet or heater', answer: false },
      { label: 'Left the room', answer: false },
      { label: 'Sudden descent', answer: true },
      { label: 'No movement 10 s', answer: true },
    ],
  },
  incident: {
    kind: 'cardiac', priority: 'P1', patientsCount: 1, floor: 7, unitNo: '704',
    chiefComplaint: 'Woman, 74, lives alone — collapsed after holding her chest, not moving. On blood thinners (head-injury risk)',
    accessNote: 'Resident fallen — DSO Residence Block C, apt 704, floor 7 · building security opens the door (key safe)',
  },
};

const PLAZA = {
  type: 'person_down_public',
  place: {
    // Silicon Oasis Park, 400 m west of DSO Station: Medic 22 is 1.0 km and just over two
    // minutes by road, in at the 51 Street gate.
    name: 'Silicon Oasis Park — central path', lng: 55.37849, lat: 25.12628,
    detail: 'Man down on the park path · not moving · people gathering around him',
  },
  cameraIds: ['DSO-PARK-CAM-07'],
  ...holdAt(6.5),
  evidence: [
    { label: 'Location', value: 'Silicon Oasis Park · central path, by the playground', anomalous: false },
    { label: 'Before the fall', value: 'Slowed, stopped, hand flat on the chest, unsteady', anomalous: true },
    { label: 'Posture', value: 'Standing → knees → lying on the path in 2 s', anomalous: true },
    { label: 'Crowd', value: 'Busy evening in the park — 40+ people in view', anomalous: false },
    { label: 'Movement since', value: 'None for 10 s', anomalous: true, stage: 'still' },
    { label: 'People around him', value: '7 stopped within 3 m — crowd opening into a circle', anomalous: true, stage: 'still' },
    { label: 'Calls received', value: '0', anomalous: false },
  ],
  corroboration: [
    { source: 'Park CCTV AI · DSO-PARK-CAM-07', result: 'Person down, no movement after the fall' },
    { source: 'Crowd analytics', result: 'Walkers converging on one point — not a queue, not an event' },
    { source: 'Weather feed', result: '31 °C, humidity 58% — heat considered' },
    { source: '998 call queue', result: 'No call from this cell in the last 10 minutes' },
  ],
  verdict: {
    label: 'Person collapsed in a crowd — possible cardiac', severity: 'HIGH', confidence: 0.9,
    ruledOut: [
      { label: 'Sitting or resting', answer: false },
      { label: 'Got up again', answer: false },
      { label: 'Exercising or stretching', answer: false },
      { label: 'Sudden descent', answer: true },
      { label: 'No movement 10 s', answer: true },
    ],
  },
  incident: {
    kind: 'cardiac', priority: 'P1', patientsCount: 1,
    chiefComplaint: 'Man collapsed in Silicon Oasis Park after holding his chest — not moving, bystanders around him',
    accessNote: 'Person collapsed — Silicon Oasis Park, central path · 51 Street gate',
  },
};

/** @type {DemoScenario[]} */
export const DEMO_SCENARIOS = [
  {
    id: 'DEMO-1',
    title: 'Multi-vehicle collision · 65 Street',
    short: 'P1 collision · DSO',
    place: { name: '65 Street — Dubai Silicon Oasis', lng: 55.38423, lat: 25.12030, detail: 'Two vehicles across the eastbound lanes · debris in lane 2' },
    cameraIds: ['RTA-CAM-211', 'RTA-CAM-212'],
    // …and a motorist who drove past phones it in. The AI call-taker links the call to this
    // incident (sim/scripts/callScripts.js, services/callTaker.js): no second incident, no
    // second ambulance.
    callIn: { afterSec: 22, script: 'collision_witness' },
    evidence: [
      { label: 'Location', value: '[55.3842, 25.1203] · 65 Street eastbound', anomalous: false },
      { label: 'Mean approach speed', value: '64 → 0 km/h in 1.3 s', anomalous: true },
      { label: 'Camera frame', value: 'COLLISION_DETECTED · 2 vehicles across lanes 1–2', anomalous: true },
      { label: 'Queue growth', value: '+11 vehicles/min behind the obstruction', anomalous: true },
      { label: 'Occupant movement', value: 'None from the second vehicle for 6 s', anomalous: true },
      { label: 'Calls received', value: '0', anomalous: false },
    ],
    corroboration: [
      { source: 'Traffic camera AI · RTA-CAM-211', result: 'Impact frame — two vehicles, airbag deployment visible' },
      { source: 'Traffic camera AI · RTA-CAM-212', result: 'Second angle confirms both vehicles at rest across lanes 1–2' },
      { source: 'Loop speed sensors', result: 'Eastbound speed 64 → 0 km/h in 1.3 s' },
      { source: '998 call queue', result: 'No call from this cell in the last 10 minutes' },
    ],
    verdict: {
      label: 'Multi-vehicle collision', severity: 'HIGH', confidence: 0.94,
      ruledOut: [
        { label: 'Breakdown', answer: false },
        { label: 'Normal congestion', answer: false },
        { label: 'Impact signature', answer: true },
        { label: 'Occupant not moving', answer: true },
      ],
    },
    incident: {
      kind: 'rta', priority: 'P1', patientsCount: 2,
      chiefComplaint: 'Two-car collision at speed — one occupant not moving',
      accessNote: 'Multi-vehicle collision — 65 Street, eastbound lanes 1–2 blocked',
    },
  },
  {
    id: 'DEMO-2',
    title: 'Pedestrian struck · 66 Street',
    short: 'P2 pedestrian · DSO',
    place: { name: '66 Street — Dubai Silicon Oasis', lng: 55.37700, lat: 25.12057, detail: 'Pedestrian down in the nearside lane · van stopped' },
    cameraIds: ['RTA-CAM-221'],
    evidence: [
      { label: 'Location', value: '[55.3770, 25.1206] · 66 Street', anomalous: false },
      { label: 'Camera frame', value: 'PERSON_DOWN · carriageway, nearside lane', anomalous: true },
      { label: 'Vehicle', value: 'Van stopped 4 m beyond, hazard lights on', anomalous: true },
      { label: 'Person movement', value: 'Moving, not standing for 20 s', anomalous: true },
      { label: 'Calls received', value: '0', anomalous: false },
    ],
    corroboration: [
      { source: 'Traffic camera AI · RTA-CAM-221', result: 'Pedestrian contact with a reversing van, person down' },
      { source: 'Pose analytics', result: 'Conscious — sitting up, guarding the left leg' },
      { source: '998 call queue', result: 'No call from this cell in the last 10 minutes' },
    ],
    verdict: {
      label: 'Pedestrian struck', severity: 'MEDIUM', confidence: 0.9,
      ruledOut: [
        { label: 'Person crossing', answer: false },
        { label: 'Vehicle contact', answer: true },
        { label: 'Person unable to stand', answer: true },
      ],
    },
    incident: {
      kind: 'rta', priority: 'P2', patientsCount: 1,
      chiefComplaint: 'Pedestrian struck by a reversing van — conscious, left leg injury',
      accessNote: 'Pedestrian struck — 66 Street, Dubai Silicon Oasis, nearside lane',
    },
  },
  {
    id: 'DEMO-3',
    title: 'Driver collapsed at the wheel · 39 Street',
    short: 'P1 cardiac · DSO',
    place: { name: '39 Street — Dubai Silicon Oasis', lng: 55.37283, lat: 25.12185, detail: 'Vehicle drifted to a stop against the kerb · driver slumped' },
    cameraIds: ['RTA-CAM-231'],
    evidence: [
      { label: 'Location', value: '[55.3728, 25.1219] · 39 Street northbound', anomalous: false },
      { label: 'Vehicle track', value: 'Drifted across a lane at 18 km/h, stopped against the kerb', anomalous: true },
      { label: 'Camera frame', value: 'DRIVER_SLUMPED · no head movement 25 s', anomalous: true },
      { label: 'Brake lights', value: 'Off — vehicle held by the kerb, not the driver', anomalous: true },
      { label: 'Calls received', value: '0', anomalous: false },
    ],
    corroboration: [
      { source: 'Traffic camera AI · RTA-CAM-231', result: 'Uncontrolled drift then stop, no braking' },
      { source: 'Cabin pose analytics', result: 'Driver slumped over the wheel, no movement' },
      { source: '998 call queue', result: 'No call from this cell in the last 10 minutes' },
    ],
    verdict: {
      label: 'Driver collapsed at the wheel', severity: 'HIGH', confidence: 0.88,
      ruledOut: [
        { label: 'Parked vehicle', answer: false },
        { label: 'Collision', answer: false },
        { label: 'Loss of control without braking', answer: true },
        { label: 'Occupant unresponsive', answer: true },
      ],
    },
    incident: {
      kind: 'cardiac_arrest', priority: 'P1', patientsCount: 1,
      chiefComplaint: 'Driver slumped at the wheel after the vehicle drifted to a stop — not responding',
      accessNote: 'Driver collapsed at the wheel — 39 Street, Dubai Silicon Oasis, northbound kerb',
    },
  },
  {
    id: 'DEMO-4',
    title: 'Major incident · collision, vehicle fire and queue shunt · 82 Street',
    short: 'Major incident · 3 at once · DSO',
    // Where the room is told to look; each part below has its own place on the road. The
    // carriageway runs west towards Silicon Central: the fire is beyond the collision, the
    // queue (and its shunt) behind it.
    place: { name: '82 Street — Dubai Silicon Oasis', lng: 55.37850, lat: 25.11500, detail: 'Three incidents on 670 m of one carriageway' },
    cameraIds: ['RTA-CAM-241'],
    group: [
      {
        delaySec: 0,
        place: { name: '82 Street — westbound lanes 1–2', lng: 55.37789, lat: 25.11456, detail: 'Three vehicles across two lanes · driver trapped in the cab' },
        cameraIds: ['RTA-CAM-241', 'RTA-CAM-243'],
        evidence: [
          { label: 'Location', value: '[55.3779, 25.1146] · 82 Street westbound', anomalous: false },
          { label: 'Mean approach speed', value: '78 → 0 km/h in 1.1 s', anomalous: true },
          { label: 'Camera frame', value: 'COLLISION_DETECTED · 3 vehicles across lanes 1–2', anomalous: true },
          { label: 'Occupant movement', value: 'Driver of the second vehicle not leaving the cab', anomalous: true },
          { label: 'Calls received', value: '0', anomalous: false },
        ],
        corroboration: [
          { source: 'Traffic camera AI · RTA-CAM-241', result: 'Impact frame — three vehicles, front-end deformation on the second' },
          { source: 'Traffic camera AI · RTA-CAM-243', result: 'Second angle confirms all three at rest across lanes 1–2' },
          { source: 'Loop speed sensors', result: 'Eastbound speed 78 → 0 km/h in 1.1 s' },
          { source: '998 call queue', result: 'No call from this cell in the last 10 minutes' },
        ],
        verdict: {
          label: 'Multi-vehicle collision, occupant trapped', severity: 'HIGH', confidence: 0.95,
          ruledOut: [
            { label: 'Breakdown', answer: false },
            { label: 'Normal congestion', answer: false },
            { label: 'Impact signature', answer: true },
            { label: 'Occupant unable to leave', answer: true },
          ],
        },
        incident: {
          kind: 'rta', priority: 'P1', patientsCount: 3,
          chiefComplaint: 'Three-vehicle collision at speed — driver trapped in the cab, two others injured',
          accessNote: 'Three-vehicle collision — 82 Street, westbound lanes 1–2 blocked',
        },
      },
      {
        delaySec: 6,
        type: 'vehicle_fire',
        place: { name: '82 Street — westbound hard shoulder', lng: 55.37609, lat: 25.11375, detail: 'Vehicle on fire on the hard shoulder · occupants out' },
        cameraIds: ['RTA-CAM-242'],
        evidence: [
          { label: 'Location', value: '[55.3761, 25.1138] · 200 m beyond the collision', anomalous: false },
          { label: 'Camera frame', value: 'FIRE_DETECTED · engine bay, flames and dark smoke', anomalous: true },
          { label: 'Thermal signature', value: 'Rising fast over 12 s', anomalous: true },
          { label: 'People', value: '2 people out of the vehicle, one on the ground', anomalous: true },
          { label: 'Calls received', value: '0', anomalous: false },
        ],
        corroboration: [
          { source: 'Traffic camera AI · RTA-CAM-242', result: 'Flame and smoke, two occupants clear of the vehicle' },
          { source: 'Pose analytics', result: 'One person down, one kneeling beside them' },
          { source: 'Weather feed', result: 'Wind direction taken for the smoke plume' },
          { source: '997 call queue', result: 'No call from this cell in the last 10 minutes' },
        ],
        verdict: {
          label: 'Vehicle fire with casualties', severity: 'HIGH', confidence: 0.92,
          ruledOut: [
            { label: 'Exhaust or dust', answer: false },
            { label: 'Flame signature', answer: true },
            { label: 'People near the vehicle', answer: true },
          ],
        },
        incident: {
          kind: 'fire_related', priority: 'P1', patientsCount: 2,
          chiefComplaint: 'Vehicle on fire on the hard shoulder — two occupants out, burns and smoke inhalation',
          accessNote: 'Vehicle fire — 82 Street, westbound hard shoulder',
        },
      },
      {
        delaySec: 12,
        place: { name: '82 Street — westbound queue', lng: 55.38180, lat: 25.11694, detail: 'Rear-end shunt in the queue behind the collision' },
        cameraIds: ['RTA-CAM-243'],
        evidence: [
          { label: 'Location', value: '[55.3818, 25.1169] · 470 m behind the collision', anomalous: false },
          { label: 'Queue', value: 'Growing +14 vehicles/min toward this camera', anomalous: true },
          { label: 'Camera frame', value: 'REAR_END · two vehicles at the tail of the queue', anomalous: true },
          { label: 'Calls received', value: '0', anomalous: false },
        ],
        corroboration: [
          { source: 'Traffic camera AI · RTA-CAM-243', result: 'Low-speed impact at the tail of the queue' },
          { source: 'Pose analytics', result: 'Driver out of the vehicle, holding their neck' },
        ],
        verdict: {
          label: 'Rear-end collision in the queue', severity: 'MEDIUM', confidence: 0.89,
          ruledOut: [
            { label: 'Stationary traffic', answer: false },
            { label: 'Impact signature', answer: true },
            { label: 'Person injured', answer: true },
          ],
        },
        incident: {
          kind: 'rta', priority: 'P2', patientsCount: 1,
          chiefComplaint: 'Rear-end shunt in the queue behind the collision — driver with neck pain',
          accessNote: 'Queue shunt — 82 Street, westbound, behind the collision',
        },
      },
    ],
  },

  // 5 — THE CALL CENTRE. The other four are raised by cameras; this one is raised by a phone.
  // No camera saw it: a passer-by dials 999 and the AI call-taker answers, asks, decides the
  // priority from the caller's answers (engines/callTriage.js), opens the incident and hands it
  // to the same dispatch engine every other incident uses — then coaches CPR until the crew
  // arrives. What the caller says is in sim/scripts/callScripts.js; everything the AI decides
  // is computed. The site is the one DEMO-3 was routed for: an ALS crew two manoeuvres away.
  {
    id: 'DEMO-5',
    title: '999 call · AI call-taker · man collapsed · 39 Street',
    short: 'P1 call · AI decides priority · DSO',
    place: { name: '39 Street — Dubai Silicon Oasis', lng: 55.37283, lat: 25.12185, detail: 'A passer-by phones 999 · no camera involved' },
    cameraIds: [],
    call: { script: 'collapse_bystander' },
  },

  // 6 — A MALL. Mall security's own camera; nobody has called.
  { id: 'DEMO-6', title: 'Mall CCTV · shopper collapses · Silicon Central', short: 'P1 collapse · mall · DSO', ...MALL },

  // 7 — A HOME. A home-care programme's thermal sensor: heat, not a picture.
  { id: 'DEMO-7', title: 'Home thermal sensor · resident collapses · DSO', short: 'P1 fall at home · DSO', ...HOME },

  // 8 — TWO REPORTS, ONE PERSON. A park camera in Silicon Oasis Park raises it; someone in
  // the crowd that gathers phones 999 once the incident is open, and the AI call-taker links the
  // call (engines/secondReport.js). Answered by Medic 22 from DSO Station, 1 km away.
  {
    id: 'DEMO-8', title: 'Park CCTV + 999 caller · same person · Silicon Oasis Park', short: 'P1 collapse · two reports · DSO',
    ...PLAZA, callIn: { afterSec: 12, script: 'plaza_collapse_witness' },
  },

  // 9 — TWO EMERGENCIES AT ONCE, 1.2 km apart and unrelated: the mall, then eight seconds
  // later the flat. Not one event (engines/cluster.js links within 800 m — these are further
  // apart, and nothing else ties them), so two incidents, two crews, no ambulance offered to
  // both. Medic 22 takes the mall; the next ALS crew takes the flat.
  {
    id: 'DEMO-9',
    title: 'Two at once · mall collapse + fall at home',
    short: '2 × P1 · Silicon Central + DSO',
    place: { name: 'Silicon Central and DSO Residence Block C', lng: 55.37564, lat: 25.11808, detail: 'Two unrelated emergencies, 1.2 km apart' },
    cameraIds: ['SCM-L1-CAM-14', 'HOME-TH-0704'],
    group: [{ delaySec: 0, ...MALL }, { delaySec: 8, ...HOME }],
  },
];

/** What is raised, and when: one part for an ordinary scenario, several for a major incident. */
export function partsOf(scenario) {
  return scenario.group ?? [{ ...scenario, delaySec: 0 }];
}

/** The detection spec for engines/detection.js. */
export function specFor(part, { runId = null } = {}) {
  return { ...base(part), runId };
}
