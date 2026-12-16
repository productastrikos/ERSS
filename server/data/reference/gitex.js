/**
 * GITEX GLOBAL 2026 — the live booth demonstration's site.
 *
 * At the stand a laptop plays the part of an edge analytics device: its camera watches the
 * stand floor, its own AI decides that somebody has fallen and not moved for ten seconds, and
 * it pushes the alert and a trimmed clip of the event to ERSS (routes/ingest.js). Nothing is
 * analysed on the ERSS server. The laptop's project lives outside this repository
 * (D:\Work\poc\fall_detection); the contract it follows is integrations/edge-video-analytics.
 *
 * Everything about WHERE is here, in one place, so the hall and stand number are a one-line
 * change: the camera (cameras.js) and the standby crew (config/poc.js, sim/live.js) read it.
 *
 * The expo runs 8–11 December 2026 at the Dubai Exhibition Centre, Expo City Dubai
 * (the summit is 7 December). Coordinates are OpenStreetMap's, checked against OSRM:
 *
 *   pin       Exhibition Boulevard beside DEC North — on the hall's access road, so the
 *             ambulance pulls up at the kerb rather than being drawn across the car park
 *   standby   the event's three ambulance posts round the hall, 163 s, 197 s and 155 s by
 *             road to the pin (OSRM, 2026-12-03 / 12-04). Every trial ambulance in Silicon Oasis is 30+
 *             minutes away, so a standby crew is first by road whatever else is happening. The
 *             nearest hospitals are Jebel Ali Hospital and Aster Jebel Ali, ~7 km.
 *
 * GITEX is the one site that is not Medic 22's (sim/scripts/demoScenarios.js): it is 35 km
 * from Silicon Oasis, so the paramedic phone (RSP-AMB122) does not get this incident.
 */

export const GITEX = Object.freeze({
  event: 'GITEX GLOBAL 2026',
  dates: '8–11 December 2026',
  venue: 'Dubai Exhibition Centre, Expo City Dubai',
  hall: 'DEC North',
  /** The stand, e.g. 'Stand B20'. Empty until it is known; shown on the incident when set. */
  booth: '',
  pin: Object.freeze({ lng: 55.15041, lat: 24.96571 }),
  accessNote: 'Exhibition Boulevard, DEC North service entrance — event security walks the crew to the stand',

  /** The booth laptop and its camera (cameras.js). The device's API key is EDGE_DEVICES. */
  deviceId: 'gitex-edge-01',
  cameraId: 'GITEX-DEC-CAM-01',

  /**
   * The event's ambulance posts and the crew on each (config/poc.js fleet + homes). THREE,
   * because the stand demonstrates again and again: a crew that answered a fall is on that job
   * for about half an hour (drive, scene, Jebel Ali Hospital, hand-over, back), and the next
   * falls — two incidents back to back is a demo the room asks for — must still get an
   * ambulance from the venue, not one from Silicon Oasis 35 minutes away. The trial fleet is
   * eleven with the third. OSRM, to the pin:
   *   Medic 50  Exhibition Boulevard, north   1.2 km · 163 s
   *   Medic 51  Exhibition Boulevard, by DEC South  1.9 km · 197 s
   *   Medic 52  DEC West                       1.1 km · 155 s   (added 2026-12-04)
   */
  standby: Object.freeze([
    Object.freeze({
      stationRef: 'STN-GITEX-01',
      stationName: 'GITEX standby point — Exhibition Boulevard',
      lng: 55.15679, lat: 24.96321,
      unitRef: 'AMB-150',
      callsign: 'Medic 50',
    }),
    Object.freeze({
      stationRef: 'STN-GITEX-02',
      stationName: 'GITEX standby point — DEC South',
      lng: 55.15022, lat: 24.95662,
      unitRef: 'AMB-151',
      callsign: 'Medic 51',
    }),
    Object.freeze({
      stationRef: 'STN-GITEX-03',
      stationName: 'GITEX standby point — DEC West',
      lng: 55.14884, lat: 24.96027,
      unitRef: 'AMB-152',
      callsign: 'Medic 52',
    }),
  ]),
});

/** "Dubai Exhibition Centre — DEC North · Stand B20" — the place line an operator reads. */
export function gitexPlaceName() {
  const where = [GITEX.hall, GITEX.booth].filter(Boolean).join(' · ');
  return `${GITEX.event} — ${where || GITEX.venue}`;
}
