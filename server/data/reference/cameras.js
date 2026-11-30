/**
 * The camera estate — every CCTV the detection engine watches.
 *
 * One kind, because the trial watches the road (config/poc.js):
 *
 *   junction — RTA traffic cameras on signal masts. Fixed bearing, wide field, looking
 *              at a carriageway. These are the cameras that see a collision.
 *
 * The indoor estate — three cameras inside The NEST, and the building and room model that
 * made "floor 3, server room" a dispatchable address — went with the indoor scenario, and
 * is kept in `_archive/indoor-scenario/`.
 *
 * The trial's OTHER cameras are not here: two on each of the eight ambulances, one on the
 * road ahead and one on the cab. They move with the vehicle rather than standing on a
 * mast, so they are named on the incidents they raise (`detected_by` — sim/live.js) rather
 * than drawn as a fixed estate on the map.
 *
 * A camera is reference data, not simulation state: the map draws the estate whether or
 * not anything is happening on it, and `engines/detection.js` cites cameras by id as the
 * evidence for a detection. The clip is what the console plays when an operator opens
 * the feed — in production this is an RTSP/HLS URL, here it is a file in web/public/media.
 *
 * Bearings are compass degrees (0 = north) for the direction the camera LOOKS, which is
 * what the map needs to draw its view cone.
 */

/** Cameras whose analytics are enabled raise detections; the rest are watch-only. */
export const CAMERAS = [
  // ── DSO Central Roundabout — the junction the collision happens at ──────────
  {
    id: 'RTA-CAM-101A',
    name: 'DSO Central Roundabout — north mast',
    kind: 'junction',
    agencyCode: 'RTA',
    lng: 55.38195, lat: 25.12712,
    bearing: 168, fovDeg: 78, rangeM: 120,
    signalId: 'DSO-SIG-101',
    buildingId: null, floor: null, roomId: null,
    analytics: ['incident_detection', 'speed', 'density'],
    clipUrl: '/media/rw_crash_cam_a.mp4',
    idleClipUrl: '/media/traffic_cctv_2.mp4',
  },
  {
    id: 'RTA-CAM-101B',
    name: 'DSO Central Roundabout — south-east mast',
    kind: 'junction',
    agencyCode: 'RTA',
    lng: 55.38281, lat: 25.12588,
    bearing: 318, fovDeg: 78, rangeM: 120,
    signalId: 'DSO-SIG-101',
    buildingId: null, floor: null, roomId: null,
    analytics: ['incident_detection', 'density'],
    clipUrl: '/media/rw_crash_cam_b.mp4',
    idleClipUrl: '/media/traffic_cctv_4.mp4',
  },
  // Context cameras on the approaches — no analytics, but an operator opens them to see
  // how far the queue has reached.
  {
    id: 'RTA-CAM-102',
    name: 'DSO West Boulevard Junction',
    kind: 'junction', agencyCode: 'RTA',
    lng: 55.37840, lat: 25.12290,
    bearing: 45, fovDeg: 72, rangeM: 110,
    signalId: 'DSO-SIG-102',
    buildingId: null, floor: null, roomId: null,
    analytics: ['density'],
    clipUrl: '/media/traffic_cctv_7.mp4',
    idleClipUrl: '/media/traffic_cctv_7.mp4',
  },
  {
    id: 'RTA-CAM-103',
    name: 'Academic City Road Entry',
    kind: 'junction', agencyCode: 'RTA',
    lng: 55.38650, lat: 25.13010,
    bearing: 225, fovDeg: 72, rangeM: 110,
    signalId: 'DSO-SIG-103',
    buildingId: null, floor: null, roomId: null,
    analytics: ['density'],
    clipUrl: '/media/traffic_cctv_9.mp4',
    idleClipUrl: '/media/traffic_cctv_9.mp4',
  },

  // ── The demonstration scenarios' cameras (sim/scenarios.js) ──────────────────
  // One mast at each scenario site, on the carriageway it watches, and a second angle
  // where the junction has one. Each looks at the point the scenario's incident is placed.
  {
    id: 'RTA-CAM-211',
    name: 'Al Ruwayyah St — DSO east mast',
    kind: 'junction', agencyCode: 'RTA',
    lng: 55.40455, lat: 25.12875,
    bearing: 105, fovDeg: 74, rangeM: 160,
    signalId: null, buildingId: null, floor: null, roomId: null,
    analytics: ['incident_detection', 'speed', 'density'],
    clipUrl: '/media/rw_crash_cam_a.mp4',
    idleClipUrl: '/media/rw_crash_cam_a.mp4',
  },
  {
    id: 'RTA-CAM-212',
    name: 'Al Ruwayyah St — eastbound gantry',
    kind: 'junction', agencyCode: 'RTA',
    lng: 55.40690, lat: 25.12770,
    bearing: 290, fovDeg: 70, rangeM: 150,
    signalId: null, buildingId: null, floor: null, roomId: null,
    analytics: ['incident_detection', 'density'],
    clipUrl: '/media/rw_crash_cam_a.mp4',
    idleClipUrl: '/media/rw_crash_cam_a.mp4',
  },
  // The corridor of the major-incident scenario, further along the same road.
  {
    id: 'RTA-CAM-241',
    name: 'Al Ruwayyah St — collision mast',
    kind: 'junction', agencyCode: 'RTA',
    lng: 55.40640, lat: 25.12700,
    bearing: 140, fovDeg: 74, rangeM: 160,
    signalId: null, buildingId: null, floor: null, roomId: null,
    analytics: ['incident_detection', 'speed', 'density'],
    clipUrl: '/media/rw_crash_cam_a.mp4',
    idleClipUrl: '/media/rw_crash_cam_a.mp4',
  },
  {
    id: 'RTA-CAM-242',
    name: 'Al Ruwayyah St — hard-shoulder mast',
    kind: 'junction', agencyCode: 'RTA',
    lng: 55.40790, lat: 25.12545,
    bearing: 140, fovDeg: 74, rangeM: 160,
    signalId: null, buildingId: null, floor: null, roomId: null,
    analytics: ['incident_detection', 'density', 'smoke'],
    clipUrl: '/media/rw_crash_cam_a.mp4',
    idleClipUrl: '/media/rw_crash_cam_a.mp4',
  },
  {
    id: 'RTA-CAM-243',
    name: 'Al Ruwayyah St — queue mast',
    kind: 'junction', agencyCode: 'RTA',
    lng: 55.40360, lat: 25.12985,
    bearing: 135, fovDeg: 74, rangeM: 160,
    signalId: null, buildingId: null, floor: null, roomId: null,
    analytics: ['incident_detection', 'speed', 'density'],
    clipUrl: '/media/rw_crash_cam_a.mp4',
    idleClipUrl: '/media/rw_crash_cam_a.mp4',
  },
  {
    id: 'RTA-CAM-221',
    name: 'Warsan St 1 — International City mast',
    kind: 'junction', agencyCode: 'RTA',
    lng: 55.41360, lat: 25.15140,
    bearing: 140, fovDeg: 74, rangeM: 150,
    signalId: null, buildingId: null, floor: null, roomId: null,
    analytics: ['incident_detection', 'speed', 'density'],
    clipUrl: '/media/rw_crash_cam_a.mp4',
    idleClipUrl: '/media/rw_crash_cam_a.mp4',
  },
  {
    id: 'RTA-CAM-231',
    name: 'Algeria St — Mirdif mast',
    kind: 'junction', agencyCode: 'RTA',
    lng: 55.42350, lat: 25.22490,
    bearing: 35, fovDeg: 74, rangeM: 150,
    signalId: null, buildingId: null, floor: null, roomId: null,
    analytics: ['incident_detection', 'speed', 'density'],
    clipUrl: '/media/rw_crash_cam_a.mp4',
    idleClipUrl: '/media/rw_crash_cam_a.mp4',
  },

  // ── Person-down cameras: a mall, a park, and a home ──────────────────────────
  // Not the RTA's: the mall's own security system, the municipality's park cameras and a
  // home-care programme's thermal sensor, each feeding its alarms to the command centre.
  // Their clips are 8 s ending on a still person; the console plays them once and holds
  // the last frame (web/src/shared/ui/CctvFeed.tsx), so a motionless body stays motionless.
  {
    id: 'CCM-L1-CAM-14',
    name: 'City Centre Mirdif — Level 1 concourse',
    kind: 'indoor', agencyCode: 'MALL',
    lng: 55.41020, lat: 25.21830,
    bearing: 45, fovDeg: 90, rangeM: 45,
    signalId: null, buildingId: 'CCM', floor: null, roomId: 'CCM-L1-CONC',
    analytics: ['person_down', 'posture', 'occupancy'],
    clipUrl: '/media/mall_fall_cam.mp4',
    idleClipUrl: '/media/mall_fall_cam.mp4',
  },
  {
    id: 'DTD-CAM-07',
    name: 'Downtown Dubai — Boulevard plaza, north mast',
    kind: 'park', agencyCode: 'DM',
    lng: 55.27580, lat: 25.19930,
    bearing: 165, fovDeg: 80, rangeM: 90,
    signalId: null, buildingId: null, floor: null, roomId: null,
    analytics: ['person_down', 'posture', 'occupancy'],
    clipUrl: '/media/park_fall_cam.mp4',
    idleClipUrl: '/media/park_fall_cam.mp4',
  },
  // A home sensor is never part of the estate drawn on the map and never opened at will:
  // `private` keeps it out of /api/reference/cameras. Its feed reaches the console only
  // inside the detection it raised.
  {
    id: 'HOME-TH-0704',
    name: 'DSO Residence Block C, apt 704 — living room (thermal)',
    kind: 'thermal', agencyCode: 'HOMECARE', private: true,
    lng: 55.38287, lat: 25.12170,
    bearing: 200, fovDeg: 90, rangeM: 8,
    signalId: null, buildingId: 'DSO-RC', floor: 7, roomId: 'DSO-RC-704-LIV',
    analytics: ['person_down', 'posture', 'heat_signature'],
    clipUrl: '/media/home_thermal_cam.mp4',
    idleClipUrl: null,
  },

];

/** Enough of a building to draw "which floor of what" (web FloorStack). */
export const BUILDINGS = {
  CCM: {
    id: 'CCM', name: 'City Centre Mirdif', floors: 3, floorLabels: ['G', 'L1', 'L2'],
    rooms: [
      { id: 'CCM-G-GATE', name: 'Gate 3 · ambulance bay', floor: 1 },
      { id: 'CCM-L1-CONC', name: 'Level 1 concourse · by the AED', floor: 2 },
      { id: 'CCM-L2-FOOD', name: 'Food court', floor: 3 },
    ],
  },
  'DSO-RC': {
    id: 'DSO-RC', name: 'DSO Residence Block C', floors: 10,
    rooms: [
      { id: 'DSO-RC-LOBBY', name: 'Lobby · security desk · key safe', floor: 1 },
      { id: 'DSO-RC-704-LIV', name: 'Apt 704 · living room', floor: 7 },
    ],
  },
};

/** A building as a detection carries it, with the room the incident is in. */
export function buildingFor(id, roomId) {
  const b = BUILDINGS[id];
  return b ? { ...b, roomId } : null;
}

const BY_ID = new Map(CAMERAS.map((c) => [c.id, c]));

export const cameraById = (id) => BY_ID.get(id) ?? null;
export const camerasFor = (ids = []) => ids.map(cameraById).filter(Boolean);

