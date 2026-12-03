/**
 * Standard operating procedures — what the console tells an operator to do, and in what
 * order, once a detection is confirmed.
 *
 * An SOP is DATA, not a component. Every scenario the simulation runs differs only in the
 * rows below: the same panel, the same phases, the same approve-and-assign button. Adding
 * a detection type is adding a key here, not writing a screen.
 *
 * There is one key, because the trial watches the road (config/poc.js). The indoor
 * procedure that used to sit beside it is in `_archive/indoor-scenario/`, intact.
 *
 * Each step declares WHO owns it and whether the platform can pre-fill it. `auto: true`
 * means the system has already done it by the time the operator reads the row — those
 * are the steps that make the case, because each one is a minute the old workflow spent
 * on the phone. `action` names an operation the console can actually perform; a step
 * with no action is an instruction to a human.
 */

export const SOPS = {
  /** A collision detected at a signalised junction. */
  rta_junction: {
    key: 'rta_junction',
    title: 'Road traffic collision — signalised junction',
    leadAgency: 'DCAS',
    supportingAgencies: ['RTA', 'DP'],
    /** What the AI proposes the moment the detection confirms. */
    advisory: {
      headline: 'Collision confirmed at a live junction — clear the approach before the ambulance arrives',
      clearTimeEstMin: 18,
      signalPlan: 'Lock DSO-SIG-101 RED; hold DSO-SIG-104 and DSO-SIG-107; extend green on DSO-SIG-105 and DSO-SIG-111 by 20 s',
      diversion: 'Divert westbound traffic via Academic City Road Entry (DSO-SIG-103)',
    },
    steps: [
      { id: 'lock', label: 'Lock the accident junction RED and hold the side approaches', owner: 'RTA', auto: true, action: 'signals.lock' },
      { id: 'divert', label: 'Open the diversion route and extend green on the absorbing corridors', owner: 'RTA', auto: true, action: 'signals.divert' },
      { id: 'cctv', label: 'Confirm the scene on both junction cameras before committing a crew', owner: 'DCAS', auto: false, action: 'cctv.open' },
      { id: 'dispatch', label: 'Dispatch the recommended ambulance', owner: 'DCAS', auto: false, action: 'dispatch.approve' },
      { id: 'police', label: 'Notify Dubai Police — carriageway obstruction, two lanes blocked', owner: 'DP', auto: true, action: 'agency.notify' },
      { id: 'corridor', label: 'Open the green corridor along the responding unit route', owner: 'RTA', auto: true, action: 'preempt.open' },
      { id: 'onscene', label: 'Crew on scene — confirm patient count against the camera', owner: 'DCAS', auto: false, action: null },
    ],
  },

  /** A vehicle on fire on the carriageway. Civil Defence leads the scene; DCAS the patients. */
  vehicle_fire: {
    key: 'vehicle_fire',
    title: 'Vehicle fire on the carriageway',
    leadAgency: 'CIVIL_DEFENCE',
    supportingAgencies: ['DCAS', 'DP', 'RTA'],
    advisory: {
      headline: 'Fire confirmed on a live carriageway — Civil Defence first, crews approach upwind',
      clearTimeEstMin: 35,
      signalPlan: 'Hold eastbound approach signals; green corridor for Civil Defence and the responding ambulance',
      diversion: 'Close the eastbound carriageway at the last junction and divert via 82 Street',
    },
    steps: [
      { id: 'cd', label: 'Alert Civil Defence — vehicle fire, occupants out, wind and plume attached', owner: 'CD', auto: true, action: 'agency.notify' },
      { id: 'police', label: 'Alert Dubai Police — cordon the carriageway', owner: 'DP', auto: true, action: 'agency.notify' },
      { id: 'hospital', label: 'Heads-up to the nearest burns unit', owner: 'DCAS', auto: true, action: 'hospital.headsup' },
      { id: 'dispatch', label: 'Dispatch the recommended ambulance, approaching upwind', owner: 'DCAS', auto: false, action: 'dispatch.approve' },
      { id: 'scene', label: 'Civil Defence on scene — confirm it is safe for the crew to reach the patients', owner: 'CD', auto: false, action: null },
    ],
  },

  // ── A person down and not getting up ───────────────────────────────────────
  // The road SOPs' `signalPlan` / `diversion` mean nothing inside a mall or a flat; these
  // carry `rows` instead — the same panel draws whichever the procedure has.

  /** A shopper collapsed inside a mall. Mall security is first on the patient, with the AED. */
  person_down_mall: {
    key: 'person_down_mall',
    title: 'Person collapsed — shopping mall',
    leadAgency: 'DCAS',
    supportingAgencies: ['Mall security'],
    advisory: {
      headline: 'Collapse confirmed indoors — security to the patient with the AED, clear the way from the ambulance bay',
      clearTimeEstMin: null,
      rows: [
        { label: 'Crew access', value: 'Gate 3 ambulance bay → service lift 2 → Level 1, 40 m east' },
        { label: 'Nearest AED', value: 'Level 1 concourse, by the escalators — 25 m from the patient' },
        { label: 'Lift', value: 'Service lift 2 held at ground for the stretcher' },
      ],
    },
    steps: [
      { id: 'security', label: 'Alert mall security control — location, camera, nearest AED', owner: 'Mall security', auto: true, action: 'agency.notify' },
      { id: 'aed', label: 'Security first-aider to the patient with the AED', owner: 'Mall security', auto: true, action: null },
      { id: 'lift', label: 'Hold service lift 2 at ground; open Gate 3 to the ambulance bay', owner: 'Mall security', auto: true, action: null },
      { id: 'cctv', label: 'Watch the patient on the concourse camera until help reaches them', owner: 'DCAS', auto: false, action: 'cctv.open' },
      { id: 'dispatch', label: 'Dispatch the recommended ambulance to Gate 3', owner: 'DCAS', auto: false, action: 'dispatch.approve' },
      { id: 'meet', label: 'Security meets the crew at the bay and walks them up', owner: 'Mall security', auto: false, action: null },
    ],
  },

  /** A collapse on a crowded public plaza or another open public space. */
  person_down_public: {
    key: 'person_down_public',
    title: 'Person collapsed — crowded public plaza',
    leadAgency: 'DCAS',
    supportingAgencies: ['Plaza security', 'DP'],
    advisory: {
      headline: 'Collapse in a crowd — security to the patient with the AED and keep a lane open for the crew',
      clearTimeEstMin: null,
      rows: [
        { label: 'Crew access', value: 'Mohammed Bin Rashid Blvd, north side — stop at the plaza edge, 40 m on foot' },
        { label: 'Nearest AED', value: 'Plaza security kiosk — 80 m' },
        { label: 'Crowd', value: 'Bystanders around the patient — security to open a lane for the stretcher' },
      ],
    },
    steps: [
      { id: 'security', label: 'Alert plaza security — location, camera, nearest AED', owner: 'Plaza security', auto: true, action: 'agency.notify' },
      { id: 'aed', label: 'Security guard to the patient with the AED', owner: 'Plaza security', auto: true, action: null },
      { id: 'crowd', label: 'Open a lane through the crowd from the boulevard to the patient', owner: 'Plaza security', auto: true, action: null },
      { id: 'cctv', label: 'Watch the patient on the plaza camera until help reaches them', owner: 'DCAS', auto: false, action: 'cctv.open' },
      { id: 'dispatch', label: 'Dispatch the recommended ambulance to the boulevard', owner: 'DCAS', auto: false, action: 'dispatch.approve' },
    ],
  },

  /**
   * A visitor down at a mass event — raised by an edge device's own AI (routes/ingest.js),
   * GITEX GLOBAL 2026 at the Dubai Exhibition Centre. The event has its own ambulance post,
   * so the crew is minutes away; what the platform adds is that nobody had to phone.
   */
  person_down_event: {
    key: 'person_down_event',
    title: 'Person down at an exhibition — not moving after a fall',
    leadAgency: 'DCAS',
    supportingAgencies: ['Event security', 'Venue medical post'],
    advisory: {
      headline: 'Fall confirmed by the stand camera — event security to the patient, keep the aisle clear for the stretcher',
      clearTimeEstMin: null,
      rows: [
        { label: 'Crew access', value: 'Exhibition Boulevard → DEC North service entrance → hall aisle to the stand' },
        { label: 'Event cover', value: 'GITEX standby ambulance on Exhibition Boulevard — first by road' },
        { label: 'Evidence', value: 'Trimmed clip of the fall from the stand camera, attached to the incident' },
      ],
    },
    steps: [
      { id: 'security', label: 'Alert event security control — hall, stand, camera', owner: 'Event security', auto: true, action: 'agency.notify' },
      { id: 'medic', label: 'Venue first-aider to the patient with the AED', owner: 'Venue medical post', auto: true, action: null },
      { id: 'aisle', label: 'Clear the aisle from the service entrance to the stand', owner: 'Event security', auto: true, action: null },
      { id: 'cctv', label: 'Watch the evidence clip and the stand camera until help reaches them', owner: 'DCAS', auto: false, action: 'cctv.open' },
      { id: 'dispatch', label: 'Dispatch the GITEX standby ambulance', owner: 'DCAS', auto: false, action: 'dispatch.approve' },
      { id: 'meet', label: 'Security meets the crew at the service entrance and walks them in', owner: 'Event security', auto: false, action: null },
    ],
  },

  /** A resident fallen at home, alone — a home-care programme's sensor raised it. */
  person_down_home: {
    key: 'person_down_home',
    title: 'Resident fallen at home — lives alone',
    leadAgency: 'DCAS',
    supportingAgencies: ['Home-care programme', 'Building security'],
    advisory: {
      headline: 'Nobody else is in the flat — the crew needs the door opened, and the patient record goes with them',
      clearTimeEstMin: null,
      rows: [
        { label: 'Crew access', value: 'Lobby — building security opens apt 704 with the programme key safe' },
        { label: 'Patient record', value: '74 y · hypertension · on blood thinners — head-injury risk after a fall' },
        { label: 'Next of kin', value: 'Daughter, 12 km away — told, asked to go to the hospital, not the flat' },
      ],
    },
    steps: [
      { id: 'programme', label: 'Notify the home-care programme caseworker', owner: 'Home-care programme', auto: true, action: 'agency.notify' },
      { id: 'kin', label: 'Notify next of kin', owner: 'Home-care programme', auto: true, action: 'agency.notify' },
      { id: 'security', label: 'Building security to the lobby with the key-safe code; hold a lift', owner: 'Building security', auto: true, action: null },
      { id: 'record', label: 'Attach the patient record to the incident and the hospital pre-alert', owner: 'DCAS', auto: true, action: null },
      { id: 'dispatch', label: 'Dispatch the recommended ambulance', owner: 'DCAS', auto: false, action: 'dispatch.approve' },
      { id: 'door', label: 'Crew at the door — security lets them in', owner: 'Building security', auto: false, action: null },
    ],
  },
};

export const sopFor = (key) => SOPS[key] ?? null;
