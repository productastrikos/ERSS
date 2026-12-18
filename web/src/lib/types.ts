/**
 * The domain model in TypeScript.
 *
 * RULE: the SQL is the source of truth and this file follows it, never the reverse.
 * The union types below mirror the enums in server/db/schema.sql exactly.
 *
 * This module is imported by BOTH surfaces (console and mobile). Neither surface
 * imports from the other — see docs/02-ARCHITECTURE §2 rule 1.
 */

// ── Enums (mirror schema.sql) ────────────────────────────────────────────────

export type AgencyCode =
  | 'DCAS' | 'POLICE' | 'CIVIL_DEFENCE' | 'COASTGUARD'
  | 'RTA' | 'MUNICIPALITY' | 'DEWA' | 'DHA' | 'NCEMA';

export type ZoneLevel = 'emirate' | 'sector' | 'community' | 'beat';

export type ZoneClass = 'urban' | 'suburban' | 'industrial' | 'freezone' | 'coastal' | 'desert';

export type UnitKind =
  | 'ALS' | 'BLS' | 'MICU' | 'MRU' | 'MCU' | 'SUPERCAR'
  | 'PRV' | 'FIRE' | 'RESCUE' | 'MARINE' | 'SUPERVISOR' | 'AIR';

export type UnitStatus =
  | 'off_duty' | 'available' | 'standby' | 'relocating' | 'assigned'
  | 'responding' | 'on_scene' | 'transporting' | 'at_hospital' | 'out_of_service';

export type Priority = 'P1' | 'P2' | 'P3' | 'P4';

export type IncidentState =
  | 'reported' | 'triaged' | 'dispatched' | 'responding' | 'on_scene'
  | 'transporting' | 'at_hospital' | 'resolved_on_scene' | 'cancelled'
  | 'non_emergency' | 'closed';

export type AssignState =
  | 'offered' | 'acknowledged' | 'declined' | 'timed_out' | 'enroute'
  | 'onscene' | 'transporting' | 'at_hospital' | 'resolved_on_scene'
  | 'cleared' | 'cancelled';

export type AdvisorySeverity = 'emergency' | 'warning' | 'alert' | 'info';

export type AdvisoryState = 'open' | 'analysing' | 'acted' | 'verifying' | 'closed' | 'dismissed';

export type IncidentSource =
  | 'call_998' | 'call_999' | 'call_997' | 'call_996' | 'app_sos'
  | 'aed_activation' | 'cad_feed' | 'sensor' | 'field_unit' | 'transfer';

export type EscalationLevel = 'LOCAL' | 'EMIRATE' | 'NRF_L1' | 'NRF_L2';

export type Role =
  | 'admin' | 'dispatcher' | 'duty_officer' | 'service_lead' | 'crisis_centre'
  | 'police_command' | 'hospital_coord' | 'infra_operator' | 'analyst'
  | 'responder' | 'citizen'
  | 'hospital_ed' | 'civil_defence' | 'police_field';

export type TriageTag = 'red' | 'yellow' | 'green' | 'black';

// ── The explainability envelope ──────────────────────────────────────────────

/**
 * Every engine output travels in this shape. The advisory and analytics components
 * take this type and CANNOT render without `factors` and `window` — which is how the
 * explainability requirement is made structural rather than aspirational.
 *
 * `confidence` is null when the engine cannot justify one. The UI then shows
 * "not enough data", which is more useful than a fabricated number.
 */
export interface EngineResult<T = number> {
  value: T | null;
  unit: string | null;
  confidence: number | null;
  window: { from: string; to: string };
  inputs: Array<{ source: string; rows: number; asOf?: string }>;
  factors: Array<{
    name: string;
    contribution: number;
    direction?: 'up' | 'down';
    detail?: string;
  }>;
  method: string;
  caveats: string[];
  meta: Record<string, unknown> & { insufficient?: boolean };
  computedAt: string;
}

// ── Core entities ────────────────────────────────────────────────────────────

export interface Agency {
  code: AgencyCode;
  name: string;
  short_name: string;
  emergency_no: string | null;
  glyph: string;
  series_slot: number;
  is_responder: boolean;
  sla_ack_sec: number;
  sla_scene_sec: number | null;
}

export interface Zone {
  ref: string;
  name: string;
  nameAr?: string | null;
  level: ZoneLevel;
  class: ZoneClass;
  parentRef?: string | null;
  population?: number | null;
  /** Dubai's daytime population exceeds its resident population by ~1.8M. */
  populationDaytime?: number | null;
  areaKm2?: number | null;
  highriseCount?: number;
}

export interface Station {
  ref: string;
  name: string;
  kind: string | null;
  /** false for Dubai's 33 unmanned Smart Police Stations — never a dispatch origin. */
  dispatchable: boolean;
  agencyCode: AgencyCode | null;
  zoneRef: string | null;
  makani: string | null;
  bays: number | null;
  lng: number;
  lat: number;
}

export type HospitalCapability =
  | 'trauma_l1' | 'stroke' | 'cath_lab' | 'burns' | 'paeds' | 'obstetric'
  | 'hyperbaric' | 'toxicology' | 'neurosurgery' | 'general';

export interface Hospital {
  ref: string;
  name: string;
  area: string | null;
  operatorClass: 'public' | 'private';
  zoneRef: string | null;
  makani: string | null;
  edBeds: number;
  edOccupied: number;
  edLoadPct: number | null;
  onDiversion: boolean;
  capabilities: HospitalCapability[];
  lng: number;
  lat: number;
}

export interface MakaniPoint {
  makani: string;
  /** Two groups of five, as the plaques show it. */
  formatted: string;
  buildingName: string | null;
  address: string | null;
  entranceNo: number;
  /** A building with many entrances gets a separate Makani number for EACH — which is
   *  the whole point of the system for emergency response. */
  entranceCount: number;
  entranceRole: string | null;
  floors: number | null;
  zoneRef: string | null;
  zoneName: string | null;
  lng: number;
  lat: number;
  otherEntrances?: Array<{ makani: string; entranceNo: number; entranceRole: string | null; lng: number; lat: number }>;
  simulated?: boolean;
}

export interface Aed {
  ref: string;
  siteName: string;
  siteKind: string | null;
  makani: string | null;
  /** DCAS runs a telemetry-enabled PAD network: opening a cabinet transmits to the
   *  control room and auto-generates a high-acuity incident. */
  telemetry: boolean;
  available: boolean;
  lng: number;
  lat: number;
  distanceM?: number;
}

export interface Unit {
  ref: string;
  callsign: string;
  kind: UnitKind;
  agencyCode: AgencyCode;
  homeStationRef: string | null;
  homeStationName?: string | null;
  capabilities: string[];
  crewSize: number;
  status: UnitStatus;
  shiftStart: string | null;
  shiftEnd: string | null;
  lng: number | null;
  lat: number | null;
  heading: number | null;
  speed: number | null;
  lastSeenAt: string | null;
  standby?: { lng: number; lat: number; reason: string | null } | null;
  currentAssignmentRef?: string | null;
  currentAssignmentState?: AssignState | null;
  currentIncidentRef?: string | null;
}

/** The incident as the queue, the map and every socket event carry it. */
export interface Incident {
  ref: string;
  kind: string;
  subkind: string | null;
  priority: Priority;
  state: IncidentState;
  outcome: string | null;

  lng: number;
  lat: number;
  makani: string | null;
  zoneRef: string | null;
  zoneName: string | null;
  sectorRef: string | null;
  /** The vertical-city problem, first class. */
  floor: number | null;
  unitNo: string | null;
  accessNote: string | null;
  /** The Makani entrance the incident is attached to — never minted, always an existing one. */
  building: {
    name: string | null;
    entranceNo: number;
    entranceCount: number;
    entranceRole: string | null;
    floors: number | null;
  } | null;

  source: IncidentSource;
  callerName: string | null;
  callerPhone: string | null;
  callerRole: string | null;

  chiefComplaint: string | null;
  triageCode: string | null;
  acuity: number | null;
  patientsCount: number;

  reportedAt: string;
  triagedAt: string | null;
  dispatchedAt: string | null;
  /** Ambulance at the ENTRANCE. */
  firstOnsceneAt: string | null;
  /** Crew at the PATIENT. In a 163-floor tower these are not the same event, and the
   *  standard response clock stops at the wrong one. */
  firstAtPatientAt: string | null;
  closedAt: string | null;

  leadAgencyCode: AgencyCode | null;
  agenciesInvolved: AgencyCode[];
  escalationLevel: EscalationLevel;

  /** reported → first on scene, seconds. The same definition as v_incident_response. */
  responseSec: number | null;

  /** The unit carrying the incident now, if any. */
  primary: {
    assignmentRef: string;
    unitRef: string;
    callsign: string;
    unitKind: UnitKind;
    state: AssignState;
    offeredAt: string;
    etaPredictedAt: string | null;
    etaMethod: string | null;
  } | null;
  activeUnits: number;

  isSeed: boolean;
  /** Part of the demo resting state — synthesised, and marked as such on screen. */
  isResting: boolean;
  runRef: string | null;
}

export interface IncidentTimelineEntry {
  id: number;
  ts: string;
  stage: string;
  label: string;
  actorKind: string | null;
  actorId: string | null;
  agencyCode: AgencyCode | null;
  detail: Record<string, unknown>;
}

export interface DispatchFactor {
  key: 'travel' | 'capability' | 'coverage' | 'crew' | 'equity';
  name: string;
  weight: number;
  score: number;
  contribution: number;
  detail: string;
}

export interface DispatchRationale {
  score: number;
  factors: DispatchFactor[];
  capabilityMatch: string[];
  coverageCostPct: number;
  crewHoursOnShift: number | null;
  equityAdjustment: number;
  travel: { method: string; confidence: number | null; factors: EngineResult['factors']; caveats: string[] };
}

export interface DispatchRecommendation {
  rank: number;
  unitRef: string;
  callsign: string;
  kind: UnitKind;
  agencyCode: AgencyCode;
  status: UnitStatus;
  distanceM: number;
  straightM: number;
  travelSec: number;
  /** Now → at the entrance, including acknowledge and turnout. */
  arrivalSec: number;
  etaSec: number;
  etaInterval: { p25: number; p75: number };
  etaConfidence: number | null;
  etaMethod: string;
  /** A motorcycle can be first to a cardiac arrest and still not carry the patient. */
  canTransport: boolean;
  /** Why this unit — shown to the dispatcher BEFORE they approve, and stored forever. */
  rationale: DispatchRationale;
}

export type Recommendation = EngineResult<{
  recommendations: DispatchRecommendation[];
  excluded: Array<{ unitRef: string; callsign: string; kind: UnitKind; straightM: number; reason: string }>;
  requirement: { kind: string; required: string[]; preferred: UnitKind[]; notes: string[] };
  weights: Record<DispatchFactor['key'], number>;
  transport: { unitRef: string; rank: number; arrivalSec: number } | null;
  /** The vertical stage, predicted separately — never folded into travel. */
  vrt: EngineResult<{ seconds: number; p25: number; p75: number; band: string }> | null;
}>;

/** What was decided, kept on the assignment forever. */
export interface StoredRationale {
  engine: string;
  computedAt: string;
  selected: (Partial<DispatchRationale> & { rank: number | null; of: number; note?: string });
  recommendedTop: { unitRef: string; score: number; arrivalSec: number } | null;
  override: { reason: string; by: string } | null;
  redispatch: { after: string; reason: 'decline' | 'timeout'; attempt: number } | null;
  excluded: Array<{ unitRef: string; reason: string }>;
  caveats: string[];
  resting?: boolean;
}

export type AssignmentAction =
  | 'acknowledge' | 'decline' | 'enroute' | 'onscene' | 'at_patient'
  | 'transporting' | 'resolve' | 'at_hospital' | 'clear' | 'cancel';

export interface Assignment {
  ref: string;
  incidentRef: string;
  unitRef: string;
  callsign: string;
  unitKind: UnitKind;
  agencyCode: AgencyCode;
  state: AssignState;
  isPrimary: boolean;

  offeredAt: string;
  acknowledgedAt: string | null;
  declinedAt: string | null;
  declineReason: string | null;
  enrouteAt: string | null;
  onsceneAt: string | null;
  atPatientAt: string | null;
  transportingAt: string | null;
  atHospitalAt: string | null;
  clearedAt: string | null;

  hospitalRef: string | null;
  hospitalName: string | null;

  vrtSec: number | null;
  vrtBreakdown: { floor: number | null; liftUsed: boolean | null; predictedSec: number | null } | null;

  routeProposedSec: number | null;
  routeProposedM: number | null;
  routeTakenSec: number | null;
  routeTakenM: number | null;
  routeProposed: Array<[number, number]> | null;
  routeTaken: Array<[number, number]> | null;

  etaPredictedAt: string | null;
  etaMethod: string | null;
  /** Predicted vs actual — the model held to account. */
  etaErrorSec: number | null;

  dispatchRationale: StoredRationale | null;
  unitPosition: { lng: number; lat: number } | null;

  /** Rendered as buttons — the UI cannot offer what the server would refuse. */
  allowedActions: AssignmentAction[];
  canTransport: boolean;
}

export interface AgencyNotification {
  agencyCode: AgencyCode;
  agencyName: string;
  notifiedAt: string;
  acknowledgedAt: string | null;
  acknowledgedBy: string | null;
  slaSec: number;
  channel: string;
  elapsedSec: number;
  /** null while unacknowledged and still inside the SLA — pending, not yet a breach. */
  met: boolean | null;
}

export interface IncidentNote {
  id: string;
  body: string;
  pinned: boolean;
  createdAt: string;
  authorName: string;
  authorRef: string;
  agencyCode: AgencyCode | null;
}

export interface IncidentDetail {
  incident: Incident;
  timeline: IncidentTimelineEntry[];
  assignments: Assignment[];
  notifications: AgencyNotification[];
  notes: IncidentNote[];
  patients: Array<Pick<Patient, 'id' | 'seq' | 'eidLast3' | 'ageBand' | 'sex' | 'chiefComplaint' | 'triageTag' | 'gcs' | 'interventions' | 'outcome'>>;
  acknowledgeTimeoutSec: number;
  serverTime: string;
}

export type Correlation = EngineResult<{
  wind: {
    fromDeg: number; towardDeg: number; speedKph: number; tempC: number | null; condition: string | null;
    asOf: string; plume: { fromDeg: number; toDeg: number } | null;
  } | null;
  populationWithin: Array<{ radiusM: number; estimate: number; basis: string }>;
  sensitiveSites: Array<{ kind: string; label: string; name: string; distanceM: number }>;
  feeds: Array<{ key: string; name: string; agencyCode: AgencyCode; isSimulated: boolean; relevance: string }>;
  recommendedAgencies: Array<{ code: AgencyCode; reasons: string[] }>;
}>;

/** GET /api/me/unit/assist — the crew's AI co-pilot (server services/crewAssist.js). */
export interface CrewAssist {
  at: string;
  assignmentRef: string;
  state: Assignment['state'];
  briefing: {
    headline: string;
    whyYou: string;
    points: Array<{ text: string; source: string }>;
    prepare: string[];
    safety: string[];
    backup: string | null;
  };
  route: {
    to: string;
    remainingM: number | null;
    etaSec: number | null;
    advice: string | null;
    trafficAhead: Array<{ level: 'moderate' | 'heavy'; cause: string; inM: number; lengthM: number; delaySec: number }>;
    simulatedTraffic: boolean;
  } | null;
  handover: { lines: Array<[string, string]>; ready: boolean };
}

/** GET /api/sos/nearest — the nearest free ambulance to a place. */
/** Where the citizen app places a demonstration caller: a road point near the paired crew. */
export interface SosDemoPlace {
  lng: number;
  lat: number;
  road: string | null;
  crew: { unitRef: string; callsign: string; kind: UnitKind; status: UnitStatus; online: boolean; straightM: number };
}

export interface NearestAmbulance {
  callsign: string;
  distanceM: number;
  etaSec: number;
  /** The paired paramedic app's crew — who an SOS from the app is sent to while it is online. */
  paired?: boolean;
}

export interface HospitalChoice {
  ref: string;
  name: string;
  capabilities: string[];
  etaSec: number;
  etaConfidence: number | null;
  distanceM: number;
  edLoadPct: number;
  inbound: number;
  onDiversion: boolean;
  meetsRequirement: boolean;
  score: number;
  reasoning: string;
}

export type HospitalRanking = EngineResult<{
  hospitals: HospitalChoice[];
  excluded: Array<{ ref: string; name: string; reason: string }>;
  requirement: { capability: string; why: string } | null;
}>;

/** Who computed a figure (server/services/analyticsSource.js). */
export interface Provenance {
  source: 'studio' | 'erss';
  /** Studio: the flow or model that computed it. */
  name?: string;
  computedAt?: string | null;
  via?: string;
  /** ERSS: why not Studio — no-studio-result | studio-stale | studio-other-period | local-mode | scoped-view */
  reason?: string | null;
  /** ERSS: when Studio's last result was computed, if there was one. */
  studioAt?: string | null;
  /** The Studio flow that computes it (flows/erss/…) and its page in Studio, when known. */
  flow?: string;
  link?: string | null;
  /** Studio: how long the flow took to compute it. */
  ms?: number | null;
}

export interface AnalyticsSourceFeature {
  label: string; studio: string; mode: 'auto' | 'studio' | 'local'; freshSec: number;
  source: 'studio' | 'erss' | null; reason: string | null; since: string | null; servedAt: string | null; lastStudioAt: string | null;
  shadow: { at: string; agree?: boolean; error?: string; pending?: boolean; diffs?: Record<string, { studio: number | null; erss: number | null; diff: number | null; ok: boolean }> } | null;
}
export interface AnalyticsSources {
  overall: 'studio' | 'erss' | 'mixed' | 'unknown';
  onStudio: number;
  fellBack: number;
  features: Record<string, AnalyticsSourceFeature>;
}

export interface KpiToday {
  window: { from: string; to: string };
  source: string;
  /** Astrikos Studio's figures, or ERSS's own (with why). */
  provenance?: Provenance;
  calls: number;
  responded: number;
  responseP50Sec: number | null;
  responseP90Sec: number | null;
  withinTargetPct: number | null;
  acknowledgeP50Sec: number | null;
  turnoutMeanSec: number | null;
  vrtP50Sec: number | null;
  vrtSamples: number;
  unitsOnDuty: number;
  unitsAvailable: number;
  unitsTotal: number;
  targetSec: number;
}

export type TriageResult = EngineResult<{ priority: Priority; code: string }>;

export interface CreateIncidentResult {
  incident: Incident;
  recommendation: Recommendation | null;
  recommendationError: string | null;
  triage: TriageResult | null;
}

export interface TransitionResult {
  assignment: Assignment;
  incident: Incident;
}

// ── Socket events (docs/04 §10) ──────────────────────────────────────────────

export interface UnitFrame {
  unitRef: string;
  lng: number;
  lat: number;
  heading: number | null;
  speed: number | null;
  status?: UnitStatus | null;
}

// ── The live picture: simulation, dashboard, feed, alerts ────────────────────

export type SimIntensity = 'quiet' | 'normal' | 'busy' | 'surge';

export interface SimState {
  running: boolean;
  intensity: SimIntensity;
  callsPerHour: number;
  autoDispatch: boolean;
  pace: 'real' | 'brisk';
  startedAt: string | null;
  startedBy: string | null;
  runRef: string | null;
  generated: number;
  autoDispatched: number;
  crews: { active: number; moving: number };
  /** The two scripted camera detections the simulation always opens with. There is one
   *  simulation control in the product; this is its progress, not a second thing to run. */
  opening: { crash: OpeningState };
  /** Calls the AI will dispatch by itself when the countdown ends. */
  pending: Array<{ incidentRef: string; dueAt: string; windowSec: number | null; priority: Priority; kind: string; zoneName: string | null }>;
  intensities: Array<{ key: SimIntensity; perHour: number }>;
  /** The demonstration (trial build): curated incidents, one at a time, end to end. */
  scenario?: DemoScenarioState | null;
}

export interface DemoScenarioState {
  index: number;
  total: number;
  id: string | null;
  title: string | null;
  short: string | null;
  place: string | null;
  phase: 'idle' | 'detecting' | 'running' | 'finished';
  incidentRef: string | null;
  /** A major-incident scenario raises several. */
  incidentRefs?: string[];
  group?: boolean;
  /** Live incidents the next scenario is waiting on — one story at a time. */
  blockedBy: number;
  startedAt: string | null;
  finishedAt: string | null;
  /** When the next one is raised by itself (idle/finished only). */
  nextAt: string | null;
  /** Phones connected now. While any is, the scripted scenarios hold: the phones drive it. */
  phones?: { citizens: number; responders: number };
  heldForPhones?: boolean;
  /** Run from the console's "Run demo" menu: only what is picked plays. */
  manual?: boolean;
  next: { index: number; title: string; short: string };
  scenarios: Array<{ id: string; title: string; short: string; group?: boolean }>;
}

export type OpeningState = 'idle' | 'running' | 'done' | 'failed';

// ── Camera detection ─────────────────────────────────────────────────────────

export type DetectionType = 'rta_junction' | 'vehicle_fire' | 'person_down_mall' | 'person_down_home' | 'person_down_public' | 'person_down_event';
/** `still` only for a person down: they must stay down and not move before anything is raised. */
export type DetectionStage = 'sensor' | 'still' | 'validate' | 'confirm' | 'alert' | 'incident';

export type CameraKind = 'junction' | 'indoor' | 'park' | 'thermal';

export interface Camera {
  id: string;
  name: string;
  kind: CameraKind;
  agencyCode: string;
  lng: number;
  lat: number;
  /** Compass degrees the camera LOOKS along; the map draws its view cone from this. */
  bearing: number;
  fovDeg: number;
  rangeM: number;
  signalId: string | null;
  buildingId: string | null;
  floor: number | null;
  roomId: string | null;
  analytics: string[];
  clipUrl: string;
  idleClipUrl: string;
  /** A camera whose own AI pushes to ERSS: it has no clip, it has a device with a live preview. */
  edgeDeviceId?: string | null;
}

export interface SopStep {
  id: string;
  label: string;
  owner: string;
  /** The platform has already done this by the time the operator reads the row. */
  auto: boolean;
  action: string | null;
}

export interface Detection {
  id: string;
  type: DetectionType;
  sop: {
    key: string;
    title: string;
    leadAgency: string;
    supportingAgencies: string[];
    /** Road procedures carry a signal plan and a diversion; indoor ones carry their own rows. */
    advisory: { headline: string; clearTimeEstMin: number | null; signalPlan?: string; diversion?: string; rows?: Array<{ label: string; value: string }> };
    steps: SopStep[];
  } | null;
  stage: DetectionStage | null;
  stageIndex: number;
  stageCount: number;
  /** The stages this detection moves through, in order (a person down has `still`). */
  stages?: DetectionStage[];
  /** When the current stage began. */
  stageAt?: string | null;
  /** A person down: how long they must stay still; the clip's length and when in it they reach the floor. */
  hold?: { stillSec: number; clipSec?: number; downAtSec?: number; external?: boolean } | null;
  detectedAt: string;
  cameras: Array<{
    id: string; name: string; kind: CameraKind; private?: boolean;
    lng: number; lat: number; bearing: number;
    floor: number | null; roomId: string | null;
    clipUrl: string; primary: boolean;
  }>;
  place: {
    name: string; lng: number; lat: number;
    floor: number | null; roomName: string | null; buildingName: string | null;
    detail?: string;
    /** Present for an indoor detection: enough of the building to draw which floor of
     *  what, because a floor number on its own is not a place anyone can be sent to. */
    building?: {
      id: string; name: string; floors: number;
      /** How the building names its floors, bottom up (a mall's G, L1, L2) — else F1, F2… */
      floorLabels?: string[];
      rooms: Array<{ id: string; name: string; floor: number }>;
      roomId: string;
    };
  };
  /** `stage`: a row that is only known once that stage has passed (e.g. "no movement 10 s").
   *  `why`: the threshold and why the value matters, shown under it (edge AI, contract v0.4). */
  evidence: Array<{ label: string; value: string; anomalous: boolean; stage?: DetectionStage; why?: string }>;
  corroboration: Array<{ source: string; result: string }>;
  verdict: {
    label: string; severity: 'LOW' | 'MEDIUM' | 'HIGH'; confidence: number;
    ruledOut: Array<{ label: string; answer: boolean }>;
  } | null;
  /** Calls received about this at the moment the camera raised it. The number the whole
   *  feature exists to make visible. */
  callsReceived: number;
  incidentRef: string | null;
  alertId: string | null;
  error: string | null;
  /** Pushed by an edge device's own AI (server routes/ingest.js), not scripted. */
  edge?: EdgeDetection | null;
  /** Ended without an incident: the person got up, or the device withdrew it. */
  cancelled?: { at: string; reason: string } | null;
  /** "Stop alert — not a real incident" (an operator, or the device withdrawing it). */
  stopped?: EdgeStop | null;
}

/** How the body moved as the person went down, and the thresholds the device used (v0.4). */
export interface EdgeKinematics {
  torsoAngleBeforeDeg?: number | null;
  torsoAngleAfterDeg?: number | null;
  peakDescentHps?: number | null;
  peakAngularDps?: number | null;
  descentMs?: number | null;
  thresholds?: {
    fallDescentHps?: number | null; slowDescentHps?: number | null;
    flatAngleDeg?: number | null; standingAngleDeg?: number | null; angularDps?: number | null;
  } | null;
}

/** DEMO MODE: the fall was played on a screen in front of the camera. */
export interface EdgeDemo {
  source: 'manual' | 'screen_detected';
  confidence: number | null;
  note: string | null;
}

export type EdgeStopReason = 'person_fine' | 'not_a_fall' | 'demo_or_test' | 'duplicate' | 'device_withdrawn';

export interface EdgeStop {
  at: string;
  reason: EdgeStopReason;
  reasonText: string;
  by: { name: string; role: string; ref: string; edge: boolean };
  note: string | null;
  incidentRef: string | null;
}

/** GET /api/edge/model — what the operators' decisions say about the device's alerts. */
export interface EdgeModelFeedback {
  since: string | null;
  raised: number;
  confirmed: number;
  stopped: number;
  rehearsals: number;
  feedback: { real: number; notReal: number };
  beforeIncident: { since: string; stopped: number; gotUp: number; withdrawn: number };
}

/** What an edge device reported about a detection it raised (contract v0.2). */
export interface EdgeDetection {
  deviceId: string;
  eventId: string;
  cameraId: string;
  model: { name?: string; version?: string } | null;
  people: { inView: number | null; down: number; within2m: number | null };
  persons: Array<{ trackId?: number | string; state?: string; stillSec?: number; bbox?: [number, number, number, number] }>;
  frame: { w: number; h: number } | null;
  stillSec: number;
  thresholdSec: number;
  fallAt: string;
  /** Signed, relative to the API — pass through apiUrl(). */
  snapshotUrl: string | null;
  clip: {
    status: 'pending' | 'received' | 'none';
    /** `quick`: the small clip a device on a slow link sends first; `full` replaces it. */
    quality?: 'quick' | 'full';
    url: string | null;
    startAt: string | null;
    endAt: string | null;
    bytes: number | null;
    receivedAt?: string;
  };
  recoveredAt: string | null;
  notes: Array<{ at: string; type: string; text: string }>;
  /** Sent from the device's "Send test alert" — a rehearsal. */
  test?: boolean;
  /** Waited on the device while it was offline — no automatic dispatch. */
  late?: { queuedSec: number | null } | null;
  kinematics?: EdgeKinematics | null;
  /** DEMO MODE: played on a screen in front of the camera — run in full, labelled everywhere. */
  demo?: EdgeDemo | null;
  privacy?: { faceBlur?: boolean } | null;
  stopped?: EdgeStop | null;
}

/** An edge analytics device's live state (`edge:status`, GET /api/edge/devices). */
export interface EdgeDevice {
  deviceId: string;
  online: boolean;
  lastSeenAt: string | null;
  uptimeSec: number | null;
  model: { name?: string; version?: string; runtime?: string } | null;
  /** The device's own view of its uplink and its send queue. */
  link: { uplinkKBps?: number | null; rttMs?: number | null; queued?: number; oldestQueuedSec?: number | null; failed?: number } | null;
  cameras: Array<{
    cameraId: string;
    name: string;
    place: { name: string; detail?: string; lng: number; lat: number };
    status: 'ok' | 'no_signal' | 'degraded' | 'offline';
    fps: number | null;
    frame: { w: number; h: number } | null;
    peopleInView: number | null;
    peopleDown: number | null;
    persons: Array<{ trackId?: number | string; state?: string; down?: boolean; stillSec?: number }>;
    activeEventId: string | null;
    /** v0.4: what the device runs with right now. */
    kinematics?: EdgeKinematics | null;
    demo?: { on: boolean; source?: 'manual' | 'screen_detected'; confidence?: number | null; note?: string } | null;
    privacy?: { faceBlur?: boolean } | null;
    calibration?: { cameraHeightM?: number | null; stillThresholdSec?: number | null; stillnessPx?: number | null; tiltDeg?: number | null } | null;
  }>;
  preview: { cameraId: string; capturedAt: string; dataUrl: string } | null;
}

export interface LiveAssignment {
  ref: string;
  state: AssignState;
  /** Which way the ambulance is driving: to the patient, or to hospital. */
  leg: 'scene' | 'hospital' | null;
  unitRef: string;
  callsign: string;
  unitKind: UnitKind;
  unitPosition: [number, number] | null;
  incidentRef: string;
  priority: Priority;
  kind: string;
  zoneName: string | null;
  incidentPosition: [number, number];
  hospital: { ref: string; name: string; position: [number, number] } | null;
  reportedAt: string;
  onsceneAt: string | null;
  etaPredictedAt: string | null;
  /** The road still ahead of the ambulance. */
  path: Array<[number, number]> | null;
  simulated: boolean;
  /** The congested stretches of the road ahead — SIMULATED in this build (server/sim/traffic.js). */
  traffic?: TrafficStretch[];
  trafficDelaySec?: number;
  remainingM?: number | null;
  speedKmh?: number | null;
}

/** One congested stretch of a route. Simulated in this build, and labelled so on screen. */
export interface TrafficStretch {
  level: 'moderate' | 'heavy';
  cause: 'traffic' | 'collision';
  /** Metres from the vehicle to the start of the stretch (0 when already in it). */
  inM?: number;
  lengthM: number;
  delaySec: number;
  path: Array<[number, number]>;
}

export interface LiveAssignments {
  at: string;
  assignments: LiveAssignment[];
  /** Units driving back to station or into a relocation post. */
  legs: Array<{ unitId: string; unitRef: string; leg: 'return' | 'relocate'; path: Array<[number, number]> }>;
}

export interface LiveSummary {
  at: string;
  kpi: KpiToday;
  trendProvenance?: Provenance;
  targets: Record<Priority, number>;
  fleet: {
    available: number; standby: number; relocating: number; assigned: number; responding: number;
    onScene: number; transporting: number; atHospital: number; offDuty: number; outOfService: number; total: number;
  };
  active: { total: number; waiting: number; P1: number; P2: number; P3: number; P4: number };
  aiDispatch: { dispatches: number; savedSec: number; faster: number; avgSavedSec: number | null; basis: string };
  hospitals: Array<{ ref: string; name: string; edBeds: number; edOccupied: number; onDiversion: boolean; occupancyPct: number | null; inbound: number }>;
  trend: Array<{ hour: number; p50Sec: number | null; n: number }>;
  sim: SimState;
}

export interface FeedItem {
  id: number;
  ts: string;
  stage: string;
  label: string;
  incidentRef: string;
  priority: Priority | null;
  kind: string | null;
  zoneName: string | null;
  unitRef: string | null;
}

export type AlertActionKind = 'open_incident' | 'dispatch_recommended' | 'relocate' | 'open_cluster' | 'open_call' | 'open_advisory' | 'open_advisories';

export interface AlertItem {
  id: string;
  at: string;
  level: 'critical' | 'warning' | 'info';
  category: string;
  title: string;
  body: string | null;
  incidentRef: string | null;
  unitRef: string | null;
  zoneRef: string | null;
  priority: Priority | null;
  actions: Array<{ kind: AlertActionKind; label: string; payload?: Record<string, unknown> }>;
  popup: boolean;
  speech: string;
  acknowledged?: boolean;
}

// ── Insights — the Concept Note's demonstration screens ──────────────────────

/**
 * What every filtered response says about its own slice. `describe` is what a card prints
 * under its title, so a chart is never an anonymous subset of the data.
 */
export interface FilterEnvelope {
  describe: Array<{ label: string; value: string }>;
  active: boolean;
  summary: string;
  /** Engines that can only honour part of the filter name the rest here. */
  honoured?: string[];
  ignored?: string[];
}

/**
 * The provenance of a prediction. Rendered next to every forecast — a forecast without
 * its method and its measured error is a decoration (docs/00 D-09).
 */
export interface ForecastMeta {
  method: string;
  /** Walk-forward one-step error over the tail of the same series. */
  mae: number | null;
  mape: number | null;
  /** How often the 80% band actually contained the next observation. */
  coverage80Pct: number | null;
  sigma?: number | null;
  season?: number;
  n?: number;
  caveats: string[];
}

/** One forecast step: the point estimate and both prediction intervals. */
export interface Band {
  lower80: number;
  upper80: number;
  lower95?: number;
  upper95?: number;
}

/** What the universal filter bar offers, counted so a dead option never appears. */
export interface FilterOptions {
  window: { days: number; to: string };
  kinds: Array<{ value: string; label: string | null; n: number | null }>;
  priorities: Array<{ value: string; label: string | null; n: number | null }>;
  sources: Array<{ value: string; label: string | null; n: number | null }>;
  outcomes: Array<{ value: string; label: string | null; n: number | null }>;
  zones: Array<{ value: string; label: string; level: string; class: string; n: number }>;
  zoneClasses: Array<{ value: string; label: string | null; n: number | null }>;
  unitKinds: Array<{ value: string; label: string | null; n: number | null }>;
  agencies: Array<{ value: string; label: string | null; n: number | null }>;
  stations: Array<{ value: string; label: string; agency: string }>;
  complaints: Array<{ value: string; label: string | null; n: number | null }>;
  escalation: Array<{ value: string; label: string | null; n: number | null }>;
  dow: Array<{ value: number; label: string }>;
  floorMax: number | null;
}

export interface AlmanacCell {
  dow: number; hour: number; calls: number;
  /** Calls per week over the window — the comparable rate. */
  perWeek: number;
  /** Next week, empirical-Bayes shrunk towards weekday × hour independence. */
  predicted: number;
  p50Sec: number | null;
  p90Sec: number | null;
  withinTargetPct: number | null;
}
export interface AlmanacResult {
  /** Who computed it: Astrikos Studio's page flow, or ERSS (server/services/studioInsights.js). */
  provenance?: Provenance;
  window: { weeks: number; to: string };
  source: string;
  filters: FilterEnvelope;
  grid: AlmanacCell[];
  peak: number;
  predictedPeakValue: number;
  busiest: AlmanacCell | null;
  predictedBusiest: AlmanacCell | null;
  weeks: number;
  total: number;
  cellsWithData: number;
  forecast: { horizonWeeks: number; method: string; caveats: string[] };
}

export interface MonthlyResult {
  /** Who computed it: Astrikos Studio's page flow, or ERSS (server/services/studioInsights.js). */
  provenance?: Provenance;
  window: { months: number; to: string };
  source: string;
  filters: FilterEnvelope;
  actual: Array<{ month: string; calls: number; urgent: number; p50Sec: number | null }>;
  partialMonth: { month: string; calls: number; urgent: number; p50Sec: number | null; elapsedDays: number; daysInMonth: number; projectedCalls: number | null } | null;
  /** Starts at the CURRENT month, so it lines up with the seasonal-naive comparison. */
  forecast: Array<{ month: string; calls: number | null } & Partial<Band>>;
  forecastUrgent: Array<{ month: string; urgent: number } & Band>;
  forecastP50: Array<{ month: string; p50Sec: number } & Band>;
  forecastMeta: ForecastMeta;
  /** The Concept Note's simple rule, kept visible beside the fitted model. */
  seasonalNaive: Array<{ month: string; calls: number | null }>;
  method: string;
  /** Last three complete months against the same three a year earlier; null when the
   *  history does not reach back a year. */
  yoy: number | null;
}

export interface DailyResult {
  /** Who computed it: Astrikos Studio's page flow, or ERSS (server/services/studioInsights.js). */
  provenance?: Provenance;
  window: { days: number; to: string };
  source: string;
  filters: FilterEnvelope;
  /** Completed days only — today is never plotted as a finished day. */
  series: Array<{ day: string; calls: number; p1: number; urgent: number; p50Sec: number | null; mean7: number }>;
  /** Today so far, reported separately so no forecast is ever fitted on a part-day. */
  partialDay: { day: string; calls: number; p1: number; urgent: number; p50Sec: number | null } | null;
  forecast: Array<{ day: string; calls: number } & Band>;
  forecastP1: Array<{ day: string; p1: number } & Band>;
  forecastP50: Array<{ day: string; p50Sec: number } & Band>;
  forecastMeta: ForecastMeta;
}

export interface CallTypeRow {
  kind: string; calls: number; priorCalls: number; sharePct: number; urgent: number;
  p50Sec: number | null; p90Sec: number | null; withinTargetPct: number | null;
  predictedCalls: number; predictedChangePct: number | null;
}
export interface CallTypesResult {
  /** Who computed it: Astrikos Studio's page flow, or ERSS (server/services/studioInsights.js). */
  provenance?: Provenance;
  window: { days: number; to: string };
  source: string;
  filters: FilterEnvelope;
  total: number;
  priorTotal: number;
  top: CallTypeRow[];
  bottom: CallTypeRow[];
  all: CallTypeRow[];
  forecast: { horizonDays: number; predictedTotal: number; predictedChangePct: number | null; method: string; caveats: string[] };
}

/**
 * One priority inside the circle: how many calls, how fast they were reached, and how
 * often that beat the priority's own target — with the same priority across the rest of
 * the filtered emirate, so "is it us or is it here" has an answer.
 */
export interface RadialPriority {
  priority: Priority;
  /** What the priority means, from the jurisdiction pack. */
  label: string;
  /** The response target this priority is held to, in seconds. */
  targetSec: number;
  calls: number;
  /** Calls an ambulance actually reached — the denominator of the timings. */
  reached: number;
  p50Sec: number | null;
  p90Sec: number | null;
  withinTargetPct: number | null;
  emirate: { calls: number; p50Sec: number | null; withinTargetPct: number | null };
}

export interface RadialResult {
  provenance?: Provenance;
  at: string;
  centre: { lng: number; lat: number };
  radiusM: number;
  window: { months: number; to: string };
  source: string;
  filters: FilterEnvelope;
  totals: {
    calls: number; perWeek: number; p50Sec: number | null; p90Sec: number | null;
    withinTargetPct: number | null; highriseCalls: number;
  };
  /** The same filtered slice WITHOUT the circle: this address against the rest of it. */
  emirate: { calls: number; p50Sec: number | null; p90Sec: number | null; withinTargetPct: number | null };
  /** Every priority, measured against its own target — see RadialPriority. */
  byPriority: RadialPriority[];
  byKind: Array<{ kind: string; calls: number }>;
  bySource: Array<{ source: IncidentSource; calls: number }>;
  hourly: Array<{ hour: number; calls: number }>;
  trend: Array<{ month: string; calls: number }>;
  forecast: Array<{ month: string; calls: number } & Band>;
  forecastMeta: ForecastMeta;
  buildings: Array<{ name: string; calls: number; urgent: number; floors: number | null; lng: number; lat: number }>;
  incidents: Array<{ ref: string; kind: string; priority: Priority; floor: number | null; reportedAt: string; lng: number; lat: number }>;
  nearestStations: Array<{ ref: string; name: string; distanceM: number; lng: number; lat: number }>;
}

export interface CompareTotals {
  calls: number; p1: number; p2: number; p3: number; p4: number;
  p50Sec: number | null; p90Sec: number | null; withinTargetPct: number | null;
}
export interface CompareRow {
  key: string; calls: number; priorCalls: number; delta: number; deltaPct: number | null;
  p50Sec: number | null; priorP50Sec: number | null;
  withinTargetPct: number | null; priorWithinTargetPct: number | null;
  /** The next window of the same length, from this row's own damped growth. */
  predictedCalls: number; predictedChangePct: number | null;
}
/** One extrapolated metric for the window after this one. */
export interface CompareNext { predicted: number; lower80: number; upper80: number; method: string }
export interface CompareResult {
  provenance?: Provenance;
  at: string;
  window: { days: number };
  source: string;
  filters: FilterEnvelope;
  current: CompareTotals;
  prior: CompareTotals;
  /** The window before the prior one: the third point the extrapolation needs. */
  before: CompareTotals;
  delta: { calls: number; callsPct: number | null; p50Sec: number | null; p90Sec: number | null; withinTargetPp: number | null };
  next: {
    calls: CompareNext | null; p1: CompareNext | null;
    p50Sec: CompareNext | null; withinTargetPct: CompareNext | null;
    method: string;
  };
  byKind: CompareRow[];
  byZone: CompareRow[];
  byHour: CompareRow[];
  byUnitKind: CompareRow[];
}

export interface CallCentreResult {
  provenance?: Provenance;
  window: { days: number; to: string };
  source: string;
  filters: FilterEnvelope;
  totals: {
    calls: number; dispatched: number; untriaged: number; perDay: number;
    callHandlingP50Sec: number | null; callHandlingP90Sec: number | null;
  };
  hourly: Array<{
    hour: number; calls: number; urgent: number;
    /** Per day — what the chart plots, so the measured profile and a one-day forecast
     *  share a scale. `calls` is the window total behind it. */
    callsPerDay: number; urgentPerDay: number;
    handlingP50Sec: number | null;
    /** Tomorrow's expectation for the same hour, where the horizon reaches it. */
    predictedCalls: number | null; lower80: number | null; upper80: number | null;
  }>;
  sources: Array<{ source: IncidentSource; calls: number }>;
  classes: Array<{ bucket: string; calls: number }>;
  complaints: Array<{ complaint: string; calls: number; urgent: number }>;
  daily: Array<{ day: string; calls: number }>;
  partialDay: { day: string; calls: number } | null;
  forecastDaily: Array<{ day: string; calls: number } & Band>;
  /** The next 24 hourly steps: what a roster is actually built against. */
  forecastHourly: Array<{ hour: number; dayOffset: number; calls: number } & Band>;
  forecastMeta: ForecastMeta & { daily: { method: string; mae: number | null; mape: number | null; coverage80Pct: number | null } };
  predictedPeakHour: { hour: number; dayOffset: number; calls: number } | null;
}

export interface EtaAccuracyResult {
  /** Who computed it: Astrikos Studio's page flow, or ERSS (server/services/studioInsights.js). */
  provenance?: Provenance;
  window: { days: number; to: string };
  source: string;
  filters: FilterEnvelope;
  samples: number;
  maeSec: number | null;
  medianErrorSec: number | null;
  within60Pct: number | null;
  within120Pct: number | null;
  earlyPct: number | null;
  histogram: Array<{ fromSec: number; toSec: number; n: number }>;
  trend: Array<{ day: string; maeSec: number | null; samples: number }>;
  forecast: Array<{ day: string; maeSec: number; lower80: number; upper80: number }>;
  forecastMeta: ForecastMeta;
}

export interface PerformanceResult {
  /** Who computed it: Astrikos Studio's page flow, or ERSS (server/services/studioInsights.js). */
  provenance?: Provenance;
  window: { days: number; to: string };
  source: string;
  filters: FilterEnvelope;
  totals: { calls: number; responded: number; p50Sec: number | null; p90Sec: number | null; withinTargetPct: number | null };
  stages: Array<{ key: string; label: string; meanSec: number | null }>;
  closeMeanSec: number | null;
  byZoneClass: Array<{ class: ZoneClass; calls: number; p50Sec: number | null; p90Sec: number | null; withinTargetPct: number | null }>;
  byPriority: Array<{ priority: Priority; calls: number; p50Sec: number | null; withinTargetPct: number | null }>;
  byUnitKind: Array<{ unitKind: UnitKind; calls: number; p50Sec: number | null; withinTargetPct: number | null }>;
  byHour: Array<{ hour: number; calls: number; p50Sec: number | null; withinTargetPct: number | null }>;
  byStation: Array<{ stationRef: string; station: string; calls: number; p50Sec: number | null; withinTargetPct: number | null }>;
  trend: Array<{ day: string; calls: number; p50Sec: number | null; withinTargetPct: number | null }>;
  partialDay: { day: string; calls: number; p50Sec: number | null; withinTargetPct: number | null } | null;
  forecast: {
    p50Sec: Array<{ day: string; p50Sec: number; lower80: number; upper80: number }>;
    withinTargetPct: Array<{ day: string; withinTargetPct: number; lower80: number; upper80: number }>;
    calls: Array<{ day: string; calls: number; lower80: number; upper80: number }>;
    meta: ForecastMeta;
  };
  preempt: { requests: number; granted: number; grantPct: number | null; meanSavedSec: number | null; totalSavedSec: number };
  eta: EtaAccuracyResult;
}

export interface ReplayableItem {
  ref: string; kind: string; priority: Priority; reportedAt: string; zoneName: string | null;
  responseSec: number | null; deltaSec: number | null; unitRef: string;
}

export interface ReplayAssignment {
  ref: string; state: AssignState; unitRef: string; callsign: string; unitKind: UnitKind;
  isPrimary: boolean; hospitalName: string | null;
  offeredAt: string; acknowledgedAt: string | null; enrouteAt: string | null; onsceneAt: string | null;
  atPatientAt: string | null; transportingAt: string | null; atHospitalAt: string | null; clearedAt: string | null;
  routeProposed: Array<[number, number]> | null; routeTaken: Array<[number, number]> | null;
  /** The road driven on the transport leg — the second half of the job. */
  routeHospital: Array<[number, number]> | null;
  routeProposedSec: number | null; routeTakenSec: number | null;
  routeHospitalSec: number | null; routeHospitalM: number | null;
  routeProposedM: number | null; routeTakenM: number | null;
  hospital: { name: string | null; lng: number; lat: number } | null;
  etaPredictedAt: string | null; etaErrorSec: number | null; vrtSec: number | null;
}

export interface ReplayResult {
  incident: {
    ref: string; kind: string; priority: Priority; state: IncidentState; outcome: string | null;
    lng: number; lat: number; floor: number | null; makani: string | null;
    buildingName: string | null; buildingFloors: number | null; zoneName: string | null; chiefComplaint: string | null;
    reportedAt: string; triagedAt: string | null; dispatchedAt: string | null;
    firstOnsceneAt: string | null; firstAtPatientAt: string | null; closedAt: string | null;
    responseSec: number | null;
  };
  assignments: ReplayAssignment[];
  route: {
    unitRef: string; proposedSec: number | null; takenSec: number | null;
    proposedM: number | null; takenM: number | null; savedSec: number | null;
    predictedAt: string | null; actualAt: string | null; errorSec: number | null;
  } | null;
  timeline: Array<{ ts: string; stage: string; label: string; detail: Record<string, unknown> }>;
  agencySla: Array<{ agencyCode: AgencyCode; agencyName: string; notifiedAt: string; acknowledgedAt: string | null; ackSec: number | null; slaSec: number; met: boolean | null }>;
  track: Array<{ unitRef: string; ts: string; lng: number; lat: number; speed: number | null; status: UnitStatus }>;
  /** What the AI said, kept: the console's reasoning, the crew co-pilot, the review. */
  ai?: ReplayAi;
}

/** One line of the kept AI log (server services/aiLog.js). */
export interface AiLogEntry {
  source: 'console' | 'crew';
  key: string;
  ts: string;
  title: string;
  detail: string | null;
  tone: StepTone | null;
  items: Array<{ label: string; value: string; tone?: StepTone }>;
  meta: Record<string, unknown> | null;
}

/** One after-action finding (server services/afterAction.js). */
export interface ReviewFinding {
  id: string;
  kind: 'good' | 'improve' | 'suggest';
  tone: StepTone | null;
  title: string;
  detail: string | null;
  metric: { label: string; value: string } | null;
}

export interface RouteOptionSummary {
  label?: string; chosen?: boolean; distanceM: number; driveSec: number; timeSec: number; trafficDelaySec: number;
  cornerLossSec: number; counts: { manoeuvres: number; roundabouts: number; uturns: number; sharp: number; turns: number };
  majorShare: number; avgKmh: number | null; topKmh: number; text: string; via: string | null;
  path?: Array<[number, number]>;
}

export interface ReplayDecisionCandidate {
  unitRef: string; callsign: string; kind: string; rank: number; score: number; arrivalSec: number;
  distanceM: number; straightM: number; trafficDelaySec: number; position: [number, number] | null;
  route: { path: Array<[number, number]>; stats: RouteOptionSummary | null; why: string[]; options: RouteOptionSummary[]; timeSec: number } | null;
}

export interface ReplayAi {
  log: AiLogEntry[];
  decision: {
    chosen: string | null; readyAt: string | null; thinkMs: number | null;
    candidates: ReplayDecisionCandidate[];
    excluded: Array<{ unitRef: string; callsign: string; kind: string; reason: string }>;
    nearest: { unitRef: string; callsign: string; kind: string; straightM: number; excluded: string | null } | null;
  } | null;
  review: ReviewFinding[];
  reviewNote: string;
  /** True when the log was kept as it happened; false when rebuilt from the record. */
  kept: boolean;
}

/** What a citizen watching their own SOS is shown — never another caller's, never history. */
export interface SosStatus {
  ref: string;
  state: IncidentState;
  assignmentState: AssignState | null;
  unitKind: UnitKind | null;
  unitCallsign: string | null;
  unitRef: string | null;
  etaSec: number | null;
  distanceM: number | null;
  assignedAt: string | null;
  onsceneAt: string | null;
  reportedAt: string;
  unitLng: number | null;
  unitLat: number | null;
  unitHeading: number | string | null;
  incidentLng: number | null;
  incidentLat: number | null;
  /** The road still between the ambulance and the caller while it is on its way — and,
   *  once the patient is aboard, the road to the hospital. */
  route: Array<[number, number]> | null;
  transportingAt?: string | null;
  atHospitalAt?: string | null;
  hospital?: { ref: string; name: string; lng: number; lat: number } | null;
  timeline: Array<{ ts: string; label: string }>;
}

// ── Patient vitals (citizen wearable → crew, hospital, report) ──────────────────

export interface VitalsPoint { ts: string; hr: number | null; spo2: number | null }

export interface VitalsFinding { key: string; tone: 'good' | 'warn' | 'bad' | 'info'; text: string }

/** engines/vitalsTrend.js — what the readings did, in a clinician's words. */
export interface VitalsAnalysis {
  window: { from: string; to: string; durationSec: number };
  samples: number;
  gaps: number;
  device: string | null;
  hr: { baseline: number; latest: number; min: number; minAt: string; max: number; maxAt: string; above120Sec: number; above150Sec: number; below50Sec: number; maxRisePerMin: number } | null;
  spo2: { baseline: number; latest: number; min: number; minAt: string; below94Sec: number; below90Sec: number; below85Sec: number; maxFallPerMin: number } | null;
  sequence: { first: 'spo2' | 'hr' | 'together' | null; leadSec: number | null; text: string | null };
  findings: VitalsFinding[];
  considerations: string[];
  prepare: string[];
  headline: string;
  severity: 'good' | 'warn' | 'bad';
}

export interface VitalsPack {
  source: 'wearable' | 'monitor';
  device: string | null;
  series: VitalsPoint[];
  analysis: EngineResult<VitalsAnalysis>;
}

// ── Incident reports (server services/reports.js) ───────────────────────────────

export type ReportAudience = 'full' | 'crew' | 'citizen';

export interface ReportDraft {
  title?: string;
  summary?: string;
  clinicalNotes?: string;
  recommendations?: string;
  notes?: string;
  hidden?: string[];
  updatedBy?: string;
  updatedAt?: string;
}

export interface IncidentReport {
  ref: string;
  audience: ReportAudience;
  generatedAt: string;
  generatedBy: string;
  simulated: boolean;
  classification: string | null;
  incident: {
    ref: string; kind: string; kindLabel: string; priority: Priority; state: IncidentState;
    outcome: string | null; outcomeLabel: string | null; source: string; sourceLabel: string; reportedBy: string | null;
    place: string | null; zoneName: string | null; lng: number; lat: number; makani: string | null;
    reportedAt: string; dispatchedAt: string | null; firstOnsceneAt: string | null; closedAt: string | null;
    chiefComplaint: string | null; accessNote: string | null; patients: number;
  };
  intervals: Array<{ key: string; label: string; from: string; to: string; sec: number; targetSec: number | null; ok: boolean | null }>;
  totals: { responseSec: number | null; targetSec: number; withinTarget: boolean | null; totalSec: number | null };
  unit: { ref: string; callsign: string; kind: UnitKind; plate: string | null; vehicle: string | null; crew: Array<{ name: string; title: string; staffId: string }> } | null;
  dispatch: {
    by: string; rank: number | null; of: number | null; score: number | null; confidence: number | null;
    alternatives: Array<{ callsign: string; kind: string; rank: number; arrivalSec: number | null; distanceM: number | null; trafficDelaySec: number; score: number; chosen: boolean }>;
    baseline: { callsign?: string; savedSec?: number } | null;
    notes: string[];
    predictedArrival: string | null;
    predictionErrorSec: number | null;
  } | null;
  route: { toScene: { distanceM: number | null; sec: number | null; proposedSec: number | null }; toHospital: { distanceM: number | null; sec: number | null } | null } | null;
  hospital: {
    ref: string; name: string; edLoadPct: number | null; chosenAt: string | null; arrivedAt: string | null;
    prealertSentAt: string | null; prealertAckAt: string | null; etaGivenSec: number | null; actualSec: number | null;
    bay: string | null; ready: string[]; message: Record<string, unknown> | null;
  } | null;
  patient: {
    profile: { bloodGroup?: string | null; allergies?: string[]; conditions?: string[]; medications?: string[]; emergencyContact?: { name: string; phone: string } | null } | null;
    triageTag: string | null; ageBand: string | null; sex: string | null;
  };
  vitals: VitalsPack | null;
  timeline: Array<{ ts: string; stage: string; label: string }>;
  review: Array<{ kind: 'good' | 'improve' | 'suggest'; tone: string; title: string; detail: string | null; metric: { label: string; value: string } | null }>;
  aiLog: Array<{ source: string; ts: string; title: string; detail: string | null; tone: string | null }>;
  draft: ReportDraft | null;
  narrative: string;
  recommendations: string[];
}

/** One row of the incident register — every incident a person may report on. */
export interface ReportRow {
  ref: string; kind: string; kindLabel: string; priority: Priority; state: IncidentState; outcome: string | null;
  source: string; sourceLabel: string; place: string | null; zoneName: string | null;
  reportedAt: string; firstOnsceneAt: string | null; closedAt: string | null;
  responseSec: number | null; targetSec: number; withinTarget: boolean | null;
  callsign: string | null; unitKind: string | null; hospital: string | null;
  hasVitals: boolean; prealerted: boolean; live: boolean;
}

export interface ServerEvents {
  'incident:new': Incident;
  'incident:update': { ref: string; patch: Incident };
  'incident:timeline': { ref: string; row: IncidentTimelineEntry };
  'incident:closed': { ref: string; outcome: string | null };
  'assignment:offer': { assignment: Assignment; incident: Incident; route: Array<[number, number]> | null; acknowledgeBy: string };
  'assignment:update': { ref: string; incidentRef: string; unitRef: string; state: AssignState; at: string };
  'unit:position': UnitFrame[];
  'units:snapshot': { at: string; units: Unit[] };
  'agency:notified': { incidentRef: string; agency: AgencyCode; at: string; slaSec: number };
  'kpi:tick': { at: string };
  'run:clock': ClockSnapshot;
  'feed:item': FeedItem;
  'alert:new': AlertItem;
  'sim:state': SimState;
  'detection:stage': Detection;
  /** An edge analytics device's live state, about once a second while it is online. */
  'edge:status': EdgeDevice;
  /** A 999 call the AI call-taker is on, each time a line is said. */
  'call:update': CallRecord;
  'decision:update': DecisionPreview;
  'dispatch:rules': DispatchRulesState;
  notify: { level: 'info' | 'warning' | 'danger' | 'success'; title: string; body: string; link?: string };
  /** Something changed on a partner alert. A ping: reread over REST. */
  'partner:update': { ref: string; party: PartnerParty; incidentRef: string; hospitalRef: string | null; state: string; at: string };
  'partner:positions': { at: string; vehicles: PartnerVehicle[]; withPaths: boolean };
  'cluster:update': { ref: string; at: string };
  'hospital:prealert': Record<string, unknown>;
  /** The PoC was restarted — to every socket, console and phones alike. Drop what you hold. */
  'sim:reset': { at: string; removed: number };
  /** Astrikos Studio produced a new result (pushed, or pulled by the bridge). Refetch /api/studio-ai. */
  'studio:result': { type: string; key: string; computedAt: string };
  /** An analytic value switched between Astrikos Studio and ERSS's own calculation. */
  'analytics:source': { feature: string; source: 'studio' | 'erss'; reason: string | null; at: string };
  /** The caller's own SOS changed; refetch /api/sos/:ref/status. A ping, never the detail. */
  'sos:update': { ref: string; at: string };
  /** The ambulance answering the caller's SOS moved. */
  'sos:position': { ref: string; unitRef: string; lng: number; lat: number; heading: number | null; speed: number | null };
  /** New wearable readings from the patient — to the crew on the job and consoles watching it. */
  'patient:vitals': { incidentRef: string; readings: VitalsPoint[]; latest: VitalsPoint; device: string | null };
}

export interface Patient {
  id: string;
  seq: number;
  eidLast3: string | null;
  ageBand: string | null;
  sex: string | null;
  chiefComplaint: string | null;
  triageTag: TriageTag | null;
  gcs: number | null;
  nabidhPulledAt: string | null;
  nabidhSummary: NabidhSummary | null;
  interventions: string[];
  destinationRef: string | null;
  prealertSentAt: string | null;
  prealertAckAt: string | null;
  outcome: string | null;
}

export interface NabidhSummary {
  allergies: Array<{ substance: string; severity: string; reaction?: string }>;
  conditions: Array<{ code: string; display: string; onset?: string }>;
  medications: Array<{ name: string; dose?: string; route?: string }>;
  encounters: Array<{ date: string; facility: string; reason: string }>;
  simulated: boolean;
}

export interface TelemetrySample {
  ts: string;
  hr: number | null;
  spo2: number | null;
  bpSys: number | null;
  bpDia: number | null;
  respRate: number | null;
  tempC: number | null;
  etco2: number | null;
  rhythm: string | null;
  ecgWaveform?: number[];
}

export interface Advisory {
  ref: string;
  severity: AdvisorySeverity;
  category: string;
  title: string;
  body: string;
  state: AdvisoryState;
  /** The explainability payload, rendered verbatim by the drill-down. */
  evidence: {
    method: string;
    window: { from: string; to: string };
    inputs: Array<{ source: string; rows: number; asOf?: string }>;
    factors: Array<{ name: string; contribution: number; direction?: 'up' | 'down'; detail?: string }>;
    confidence: number | null;
    sampleSize?: number;
    baseline?: number;
    target?: number;
  };
  zoneRefs: string[];
  incidentRef: string | null;
  recommendedAction: string | null;
  assignedAgencyCode: AgencyCode | null;
  ownerRef: string | null;
  actedAt: string | null;
  slaDueAt: string | null;
  baselineValue: number | null;
  targetValue: number | null;
  measuredValue: number | null;
  detector: string;
  createdAt: string;
}

// ── Session & bootstrap ──────────────────────────────────────────────────────

export interface SessionUser {
  id: string;
  ref: string;
  name: string;
  role: Role;
  roleLabel: string;
  surface: 'console' | 'mobile';
  agencyCode: AgencyCode | null;
  zoneScope: string[];
  unitId: string | null;
  /** The one emergency department a hospital app account answers for. */
  hospitalRef?: string | null;
  hospitalName?: string | null;
  /** password | uaepass | uaepass_demo */
  authMethod?: string;
  locale: string;
  capabilities: string[];
}

// ── UAE PASS (server routes/uaepass.js, docs/15) ─────────────────────────────

export interface UaePassIdentity {
  ref: string;
  name: string;
  role: string;
  surface: 'console' | 'mobile';
  detail: string | null;
  maskedId: string;
}

export interface UaePassConfig {
  mode: 'demo' | 'staging' | 'production' | 'off';
  available: boolean;
  live: boolean;
  sandbox: boolean;
  signupUrl: string;
  identities: UaePassIdentity[];
}

// ── Partner apps (server services/partners.js) ───────────────────────────────

export type PartnerParty = 'HOSPITAL' | 'CIVIL_DEFENCE' | 'POLICE';
export type PartnerStep = 'acknowledge' | 'enroute' | 'onscene' | 'controlled' | 'standdown';

export interface PartnerPayload {
  kind?: 'heads_up' | 'prealert';
  why?: string[] | string | null;
  // hospital
  expectedEtaSec?: number | null;
  distanceM?: number | null;
  ready?: string[];
  etaAt?: string;
  etaSec?: number | null;
  unit?: string;
  patient?: string;
  vitals?: string | null;
  crewLead?: string | null;
  bay?: string;
  standDownReason?: string;
  // agency
  wind?: { fromDeg: number; speedKph: number } | null;
  population?: Array<{ radiusM: number; estimate: number }>;
  sensitive?: Array<{ label: string; name: string; distanceM: number }>;
  /** Where the nearest vehicle is starting from. */
  start?: [number, number] | null;
}

export interface PartnerScene {
  ambulances: Array<{ ref: string; callsign: string; kind: UnitKind; state: AssignState; etaAt: string | null; hospital: string | null }>;
  partners: Array<{ party: PartnerParty; partyName: string; state: string; callsign: string | null }>;
}

export interface PartnerAlert {
  ref: string;
  party: PartnerParty;
  partyName: string;
  state: string;
  live: boolean;
  incidentRef: string;
  assignmentRef: string | null;
  priority: Priority;
  kind: string;
  kindLabel: string;
  complaint: string | null;
  place: string;
  zoneName: string | null;
  position: [number, number];
  patients: number;
  reportedAt: string;
  hospital: { ref: string; name: string } | null;
  unit: { ref: string; callsign: string; kind: UnitKind; post: string | null } | null;
  cluster: { ref: string; level: 'linked' | 'major'; incidents: number; patients: number; spreadM: number } | null;
  payload: PartnerPayload;
  alertedAt: string;
  acknowledgedAt: string | null;
  acknowledgedBy: string | null;
  enrouteAt: string | null;
  onsceneAt: string | null;
  controlledAt: string | null;
  closedAt: string | null;
  simulated: boolean;
  scene?: PartnerScene | null;
  /** Hospital board only: the ambulance coming here, and its road. */
  ambulance?: { ref: string; callsign: string; kind: UnitKind; status: UnitStatus; lng: number | null; lat: number | null; heading: number | null } | null;
  liveDrive?: { etaSec: number | null; remainingM: number | null; speedKmh: number | null } | null;
  path?: Array<[number, number]> | null;
}

export interface HospitalBoard {
  hospital: {
    ref: string; name: string; area: string | null; edBeds: number; edOccupied: number; onDiversion: boolean;
    capabilities: string[]; position: [number, number]; inbound: number;
  };
  alerts: PartnerAlert[];
  history: PartnerAlert[];
  serverTime: string;
}

export interface AgencyBoard {
  party: PartnerParty;
  partyName: string;
  alerts: PartnerAlert[];
  history: PartnerAlert[];
  serverTime: string;
}

export interface PartnerVehicle {
  alertRef: string;
  incidentRef: string;
  party: PartnerParty;
  unitRef: string;
  callsign: string;
  unitKind: UnitKind;
  state: string;
  position: [number, number];
  heading: number | null;
  speedKmh: number | null;
  etaSec: number | null;
  simulated: boolean;
  path?: Array<[number, number]> | null;
}

/** Several incidents at one place and time, run as one event (server engines/cluster.js). */
export interface MajorIncident {
  ref: string;
  level: 'linked' | 'major';
  centre: [number, number];
  radiusM: number;
  spreadM: number;
  incidentCount: number;
  patients: number;
  declaredAt: string;
  closedAt: string | null;
  incidents: Array<{
    ref: string; kind: string; kindLabel: string; priority: Priority; state: IncidentState; patients: number;
    complaint: string | null; place: string | null; position: [number, number]; reportedAt: string;
    firstOnsceneAt: string | null; closedAt: string | null;
    ambulances: Array<{
      ref: string; unitRef: string; callsign: string; kind: UnitKind; state: AssignState; etaAt: string | null;
      hospital: { ref: string; name: string } | null; live: { etaSec?: number | null; remainingM?: number | null } | null;
    }>;
  }>;
  ambulancesActive: number;
  agencies: Array<{
    ref: string; party: PartnerParty; partyName: string; state: string; callsign: string | null; unitKind: UnitKind | null;
    post: string | null; incidentRef: string; etaSec: number | null; simulated: boolean;
  }>;
  hospitals: Array<{
    ref: string; name: string; edLoadPct: number | null; expected: number; inbound: number; acknowledged: number; bays: string[];
  }>;
}

export interface ClockSnapshot {
  runRef: string | null;
  state: 'idle' | 'running' | 'paused';
  speed: number;
  cursorSec: number;
  now: string;
  isScenario: boolean;
}

export interface IntegrationStatus {
  live: boolean;
  label: string;
}

/**
 * What this build is scoped to. With `enabled`, the console is the agreed trial: a small
 * ambulance fleet, road incidents only, raised by cameras and dispatched automatically.
 */
export interface PocScope {
  enabled: boolean;
  /** Ambulances in the trial — quoted, not counted, so the agreed number is the one shown. */
  fleetSize: number;
  camerasPerUnit: number;
  /** No floors, rooms or buildings: every incident is on the carriageway. */
  roadOnly: boolean;
  /** False: no 998 call stream and no manual call-taking — cameras raise the work. */
  calls: boolean;
}

export interface Bootstrap {
  user: SessionUser | null;
  jurisdiction: {
    code: string;
    name: string;
    country: string;
    timezone: string;
    locale: string;
    bbox: { minLng: number; minLat: number; maxLng: number; maxLat: number };
    centre: { lng: number; lat: number };
    hierarchy: { levels: ZoneLevel[]; labels: Record<ZoneLevel, string>; sectorCount: number };
    priorities: Array<{ code: Priority; label: string; targetSec: number; share: number }>;
    targets: Record<string, number | string>;
    population: { resident: number; daytime: number; daytimeWindow: { fromHour: number; toHour: number } };
    escalationLevels: Array<{ code: EscalationLevel; label: string; authority: string }>;
    dataClassification: string[];
  };
  /** The proof-of-concept scope (server/config/poc.js). */
  poc: PocScope;
  agencies: Agency[];
  feeds: Array<{
    key: string; name: string; kind: string; classification: string;
    is_simulated: boolean; last_update: string | null; agency_code: AgencyCode;
  }>;
  scenarios: Array<{ ref: string; name: string; summary: string; tier: number; duration_sec: number; grounding: Record<string, unknown> }>;
  activeRun: { ref: string; state: string; speed: number; cursor_sec: number; scenario_ref: string; name: string } | null;
  clock: ClockSnapshot;
  /** Which integrations are LIVE and which are mocked — drives the permanent
   *  "simulated source" chips. Being visibly honest about this is worth more in a
   *  tender demo than appearing to have every integration. */
  integrations: Record<'makani' | 'nabidh' | 'cad' | 'rta' | 'push' | 'llm', IntegrationStatus>;
  audit: { seq: number; ts: string } | null;
  serverTime: string;
}

// ── API helpers ──────────────────────────────────────────────────────────────

export interface Paged<T> {
  items: T[];
  nextCursor: string | number | null;
}

export interface ApiErrorShape {
  error: { code: string; message: string; detail?: unknown; hint?: string };
}

export type GeoJSONFeatureCollection = {
  type: 'FeatureCollection';
  features: Array<{ type: 'Feature'; geometry: unknown; properties: Record<string, unknown> }>;
  meta?: Record<string, unknown>;
};


// ── The AI's reasoning, and the detail behind the dashboard's cards ─────────
//
// server/services/decisions.js, dispatchRules.js, liveDetail.js.

export interface DecisionFactor { key: string; name?: string; weight: number; score: number; contribution: number; detail?: string }

export interface DecisionCandidate {
  unitRef: string;
  callsign: string;
  kind: UnitKind;
  rank: number;
  score: number;
  arrivalSec: number;
  travelSec: number;
  distanceM: number;
  straightM: number;
  trafficDelaySec: number;
  canTransport: boolean;
  position?: [number, number] | null;
  route?: {
    path: Array<[number, number]>; distanceM: number; delaySec: number; congestedM: number; traffic: TrafficStretch[];
    /** The drive model's read of the road (server engines/drive.js) — present on new decisions. */
    stats?: RouteOptionSummary | null;
    why?: string[];
    options?: RouteOptionSummary[];
  } | null;
  factors: DecisionFactor[];
}

/** What the AI is weighing for an incident, pushed the moment it knows (socket `decision:update`). */
export interface DecisionPreview {
  incidentRef: string;
  status: 'thinking' | 'ready' | 'no_unit' | 'failed';
  startedAt: string;
  readyAt: string | null;
  thinkMs: number | null;
  fleet: Array<{ ref: string; callsign: string; kind: UnitKind; status: UnitStatus; position: [number, number] | null; onIncident: string | null }>;
  candidates: DecisionCandidate[];
  chosen: string | null;
  firstChoice: string | null;
  notes: Array<{ key: string; text: string; tone: string; at: string }>;
}

export type StepTone = 'info' | 'ai' | 'good' | 'warn' | 'bad' | 'muted';

export interface DecisionStep {
  key: string;
  at: string;
  state: 'done' | 'active';
  tone: StepTone;
  title: string;
  detail?: string | null;
  items: Array<{ label: string; value: string; tone?: StepTone }>;
  /** Which ambulance(s) this step concerns — the whole scanned fleet, the top routed/
   *  scored candidates, or the one chosen/assigned unit. Lets the live map highlight the
   *  ambulances a step is talking about as the AI log advances. */
  unitRefs?: string[];
}

export interface CrewMember { name: string; role: 'driver' | 'lead' | 'physician'; title: string; staffId: string; yearsService: number; certs: string[] }

export interface UnitProfile {
  demo: true;
  plate: string;
  vehicle: string;
  year: number;
  equipment: string[];
  crew: CrewMember[];
  driver: CrewMember | null;
  lead: CrewMember | null;
  cameras: Array<{ id: string; name: string; facing: 'road' | 'cab'; note: string }>;
}

export interface LiveDrive {
  remainingM: number;
  speedKmh: number | null;
  trafficAhead: Array<Omit<TrafficStretch, 'path'>>;
  /** The drive in progress — to the scene, to hospital, back to station. */
  leg?: 'scene' | 'hospital' | 'return' | 'relocate' | null;
  /** Seconds to the end of this leg at the pace it is being driven, queues included. */
  etaSec?: number | null;
}

export type DecisionPhase = 'detected' | 'thinking' | 'decided' | 'dispatched' | 'enroute' | 'onscene' | 'transport' | 'closed';

export interface DecisionTrace {
  at: string;
  incident: {
    ref: string; kind: string; kindLabel: string; priority: Priority; state: IncidentState;
    place: string; zoneName: string | null; position: [number, number]; reportedAt: string; targetSec: number;
    source: string; detectedBy: string | null; patients: number; complaint: string | null;
    firstOnsceneAt: string | null; closedAt: string | null; detectionId: string | null;
    clusterRef?: string | null; clusterLevel?: 'linked' | 'major' | null;
  };
  phase: DecisionPhase;
  steps: DecisionStep[];
  candidates: DecisionCandidate[];
  chosenRef: string | null;
  preview: { status: DecisionPreview['status']; startedAt: string; readyAt: string | null; thinkMs: number | null; trafficApplied: boolean; mode: 'ai' | 'custom' | null } | null;
  pending: { dueAt: string; windowSec: number | null; held: boolean } | null;
  assignment: {
    ref: string; state: AssignState; unitRef: string; callsign: string; unitKind: UnitKind;
    etaPredictedAt: string | null; hospital: { ref: string; name: string } | null;
    profile: UnitProfile | null; live: LiveDrive | null;
  } | null;
}

export interface DispatchRules {
  autoDispatch: Record<Priority, boolean>;
  windowSec: Record<Priority, number>;
  weights: { travel: number; capability: number; coverage: number; crew: number };
  requireAlsForP1: boolean;
  reserveMin: number;
  escalateArrivalSec: number;
  avoidTraffic: boolean;
}

export interface DispatchRulesState {
  mode: 'ai' | 'custom';
  rules: DispatchRules;
  notes: string[];
  fleet: { free: number | null; total: number };
  updatedBy: string | null;
  updatedAt: string | null;
  aiDefaults: DispatchRules;
  custom: DispatchRules | null;
  limits: { windowSec: [number, number]; reserveMin: [number, number]; escalateArrivalSec: [number, number] };
}

export interface AutoDispatchReport {
  at: string;
  rules: DispatchRulesState;
  outlook: {
    units: Array<{ ref: string; callsign: string; kind: UnitKind; status: UnitStatus; free: boolean; state: AssignState | null; incidentRef: string | null; priority: Priority | null; position: [number, number] | null; freeInSec: number | null }>;
    freeNow: number; freeIn10: number; freeIn20: number; basis: string;
  };
  demand: { perHour: number; samples: number; basis: string } | null;
  stats: {
    dispatches: number; medianDecisionSec: number | null; medianResponseSec: number | null; savedSec: number;
    fasterThanNearest: number; medianAbsEtaErrorSec: number | null; overrides: number; manual: number;
  };
  decisions: Array<{
    assignmentRef: string; incidentRef: string; priority: Priority; kind: string; zoneName: string | null;
    unitRef: string; callsign: string; byAi: boolean; rank: number | null; of: number | null;
    decisionSec: number; responseSec: number | null; savedSec: number; nearest: string | null;
    etaErrorSec: number | null; trafficApplied: boolean; override: { reason: string; by: string } | null; offeredAt: string;
  }>;
  findings: Array<{ severity: 'high' | 'medium' | 'info' | 'good'; title: string; detail: string }>;
}

export interface UnitDetail {
  at: string;
  unit: Unit & { stationName: string | null };
  profile: UnitProfile | null;
  telemetry: { speedKmh: number; heading: number | null; lightsAndSiren: boolean; lastFixSecAgo: number | null; position: [number, number] | null };
  job: {
    assignmentRef: string; state: AssignState; incidentRef: string; kind: string; priority: Priority; zoneName: string | null;
    hospitalName: string | null; reportedAt: string; etaPredictedAt: string | null; remainingM: number | null;
    trafficAhead: LiveDrive['trafficAhead'];
  } | null;
  today: {
    jobs: number; completed: number; medianResponseSec: number | null; distanceKm: number; busyPct: number | null; onShiftSec: number | null;
    recent: Array<{ assignmentRef: string; incidentRef: string; kind: string; priority: Priority; zoneName: string | null; state: AssignState; offeredAt: string; responseSec: number | null }>;
  };
}

// ── The AI call-taker and the forecast (server services/callTaker.js, services/foresight.js) ──

export interface CallTag { label: string; value: string; tone?: 'good' | 'warn' | 'bad' | 'ai' }

/** One line of a 999 call: what the caller said, what the AI said, or what the platform did. */
export interface CallLine {
  id: string; ts: string;
  speaker: 'ai' | 'caller' | 'system';
  text: string;
  /** What the AI understood from this line, or did because of it. */
  tags: CallTag[];
}

export interface CallRecord {
  id: string;
  /** Null until the call belongs to an incident (a new emergency has none until the AI opens it). */
  incidentRef: string | null;
  channel: string;
  status: 'live' | 'ended';
  /** linked: the same emergency a camera already raised · new: the AI opened an incident from the call. */
  mode: 'linked' | 'new' | null;
  startedAt: string;
  endedAt: string | null;
  durationSec: number | null;
  caller: {
    number: string; language: string;
    location: { lng: number; lat: number; name: string | null; distanceM: number | null; method: string };
  };
  link: {
    linked: boolean; distanceM: number; apartSec: number; method: string;
    factors: Array<{ label: string; value: string; ok: boolean; rule: string }>;
  } | null;
  triage: {
    priority: Priority; kind: string; kindLabel: string; patients: number; why: string;
    rules: Array<{ label: string; detail: string; sets: string }>;
    method: string; applied: boolean; handlingSec: number | null;
    previous?: Priority; recommended?: Priority;
  } | null;
  transcript: CallLine[];
  facts: Array<{ label: string; value: string; tone?: 'good' | 'warn' | 'bad' }> | null;
  handling: Array<{ ok: boolean; text: string }>;
  /** False for a LIVE 998 call: a real person on a phone (server services/liveCall.js). */
  simulated: boolean;
  live?: boolean;
  /** What a live caller is saying right now, before they finish the sentence. */
  partial?: string | null;
  /** The voice agent behind a live call — never the key. */
  agent?: { provider: string; ready: boolean; model: string; grokTurns: number; rulesTurns: number; lastError?: string | null } | null;
}

/** What the live 998 line can do on the server: hear the caller (Whisper), speak (a voice). */
export interface CallVoice {
  stt: boolean;
  sttModel: string | null;
  tts: boolean;
  ttsNote: string | null;
}

export interface ForecastItem {
  key: string;
  category: string;
  tone: 'good' | 'warn' | 'bad' | 'info';
  likelihood: 'likely' | 'possible' | 'on_track';
  /** When the alert is expected; null when it depends on an event ("when transport starts"). */
  expectedAt: string | null;
  when?: string;
  /** The alert has since been raised for real. */
  raised?: boolean;
  title: string;
  detail: string;
  basis: Array<{ label: string; value: string }>;
  suggest: string | null;
}

export interface Forecast {
  method: string;
  caveats: string[];
  value: { incidentRef: string; at: string; closed: boolean; headline: string; comingCount: number; items: ForecastItem[]; ml?: MlPrediction };
}

/**
 * Astrikos Studio's ML prediction for one incident (server/services/studioPredict.js): its
 * response time and whether it meets its target, from what was known once the ambulance was
 * chosen. `provenance.source` is 'none' when there is nothing (yet): not dispatched, or Studio
 * could not answer — ERSS has no ML model of its own to fall back on.
 */
export interface MlPrediction {
  responseSec?: number | null;
  withinTargetPct?: number | null;
  targetSec?: number | null;
  algorithm?: string;
  execution?: string;
  inputs?: { priority: string; kind: string; zoneClass: string | null; unitKind: string; hour: number; weekday: number; routeEtaSec: number };
  /** Once the ambulance has arrived: what happened, to hold the prediction to account. */
  actual?: { responseSec: number; withinTarget: boolean | null } | null;
  provenance: { source: 'studio' | 'none'; reason?: string; name?: string; computedAt?: string; ms?: number | null; model?: string };
  /** The models' last check against completed responses; a model that failed it is held back (its figure is null). */
  check?: MlCheck | null;
}
export type MlCheck = { at: string; responses: number; responseMaeSec: number | null; baselineMaeSec: number; responsePasses: boolean; withinTargetRightPct: number | null; baseRatePct: number; targetPasses: boolean };

// ── Events — planned mass gatherings and the AI's medical-cover plan ─────────

export type FruinBand = 'A' | 'B' | 'C' | 'D' | 'E' | 'F';
export type EventPhaseKey = 'buildup' | 'peak' | 'egress';
type At = { lng: number; lat: number };

export interface EventSummary {
  ref: string; name: string; short: string; venue: string; kind: string; organiser: string;
  focus: At & { name: string };
  focusAt: string; opensAt: string; endsAt: string;
  attendance: number; peakOnSite: number;
  status: 'upcoming' | 'live' | 'past'; daysAway: number;
  approved: { by: string; at: string } | null;
}
export interface EventZone extends At { ref: string; name: string; areaM2: number; share: number }
export interface EventSite extends At { ref: string; name: string; access: 'open' | 'emergency_lane' }
export interface EventExitLoad extends At {
  ref: string; name: string; widthM: number; inflowPerSec: number;
  capacityPersonsPerSec: number; exceeded: boolean; marginPct: number;
}
export interface EventSlot {
  min: number; at: string; phase: EventPhaseKey; people: number;
  zones: Array<{ ref: string; persons: number; density: number; los: FruinBand }>;
}
export interface EventPost extends At {
  rank: number; ref: string; name: string; access: 'open' | 'emergency_lane';
  coversPct: number; covers: { crowd: number; exits: number; history: number };
  areas: string[]; hotspotsInReach: number;
  crew: { als: number; bls: number; bikes: number; label: string };
  from: (At & { ref: string; name: string; distanceM: number }) | null;
  hospital: (At & { ref: string; name: string; roadKm: number; minutes: number }) | null;
}
export interface EventPhase {
  key: EventPhaseKey; label: string; from: string | null; peopleAtPeak: number;
  coveredPct: number; baselinePct: number; posts: EventPost[];
}
export interface EventMove { at: string | null; phase: EventPhaseKey; from: (At & { ref: string; name: string }) | null; to: At & { ref: string; name: string } }
export interface EventFinding { key: string; tone: 'bad' | 'warn' | 'good' | 'info'; at: string | null; title: string; detail: string; suggest: string | null }
export interface EventPlan {
  method: string; caveats: string[]; computedAt: string;
  provenance?: Provenance;
  value: {
    summary: EventSummary;
    reachM: number;
    need: { ambulances: number; posts: number; bikeTeams: number; treatmentTents: number };
    patients: { presentations: number; transports: number; multiplier: number; peakPerHour: number; peakAt: string | null; curve: Array<{ at: string; perHour: number }> };
    exits: EventExitLoad[];
    slots: EventSlot[];
    phases: EventPhase[];
    moves: EventMove[];
    findings: EventFinding[];
    peak: { at: string; people: number; worstZone: { ref: string; name: string; los: FruinBand; density: number; persons: number } };
    hotspots: Array<At & { calls: number; urgent: number }>;
    stations: Array<At & { ref: string; name: string }>;
    hospitals: Array<At & { ref: string; name: string; edBeds: number; distanceM: number }>;
    geometry: {
      focus: At & { name: string };
      zones: EventZone[];
      exits: Array<At & { ref: string; name: string; widthM: number }>;
      closures: Array<{ ref: string; name: string; path: Array<[number, number]> }>;
      route: Array<[number, number]> | null;
      sites: EventSite[];
    };
  };
}

// ── The AI advisory page — forecasts per incident, and how they changed ──────

export interface AdvisedIncident {
  ref: string; kind: string; priority: Priority; complaint: string | null; source: string; reportedAt: string | null;
  versions: number; lastAt: string | null; coming: number; state: string; live: boolean;
}
export interface AdvisoryHistory {
  ref: string; kind: string; priority: Priority; complaint: string | null; source: string; reportedAt: string | null;
  versions: Array<{ at: string; headline: string; coming: number; items: Array<ForecastItem & { isNew?: boolean; sig?: string }> }>;
}

export interface PastAdvisory {
  ref: string; kind: string; priority: Priority; complaint: string | null; source: string; reportedAt: string;
  zoneName: string | null; callsign: string | null; responseSec: number; targetSec: number | null; withinTarget: boolean | null;
}
export interface RetroForecast {
  method: string; caveats: string[];
  provenance?: Provenance;
  value: {
    ml?: MlPrediction;
    incidentRef: string; at: string; headline: string; retro: true;
    incident: { ref: string; kind: string; priority: Priority; complaint: string | null; source: string; zoneName: string | null; reportedAt: string };
    items: Array<ForecastItem & { outcome: { verdict: 'right' | 'partly' | 'wrong' | 'unknown'; text: string } }>;
    score: { right: number; partly: number; checked: number };
    timeline: Array<{ label: string; at: string; key?: boolean }>;
  };
}

// ── Astrikos Studio results (server/services/studioBridge.js) ─────────────────

export interface StudioResult<P = unknown> {
  type: string;
  key: string;
  computedAt: string;
  validUntil: string | null;
  /** Past valid_until: the console shows it as waiting for Studio. */
  stale: boolean;
  source: { kind?: string; name?: string; model?: string; execution?: string; kpi?: string };
  payload: P;
  via: 'push' | 'pull';
  receivedAt: string;
}

/** The Data sources page (server/services/dataCatalogue.js). */
export interface DataCatalogueApi {
  subsystem: string; api: string; what: string;
  kind: 'studio' | 'model' | 'live' | 'erss';
  feature: string | null;
  studio?: string | null;
  flow?: { path: string | null; link: string | null; schedule?: string } | null;
  mode?: string;
  freshSec?: number | null;
  source?: 'studio' | 'erss' | null;
  reason?: string | null;
  since?: string | null;
  servedAt?: string | null;
  lastStudioAt?: string | null;
  queue?: { waiting: number; active: number; answers: number; msP50: number | null; lastAsked: string | null } | null;
  model?: string | null;
}
export interface DataCatalogueFlow {
  flow: string; name: string; title: string; path: string; link: string | null; feature: string; mode: string;
  endpoints: string[]; requests: number; active: number; waiting: number; hits: number;
  lastAsked: string | null; answers: number; lastAnswer: string | null; msP50: number | null;
}
export interface DataCatalogueModel {
  key: string; execution: string; task: string; algorithm: string; file: string; trainedAt: string | null;
  metrics: Record<string, number | string> | null; target: string | null; features: number | null; trainSamples: number | null;
}
export interface DataCatalogue {
  at: string;
  bridge: StudioBridgeStatus;
  summary: { apis: number; studio: number; onStudioNow: number; fallback: number; notAskedYet: number; model: number; live: number; erss: number };
  apis: DataCatalogueApi[];
  flows: DataCatalogueFlow[];
  ml: {
    models: DataCatalogueModel[];
    predictions: { predictions: number; today: number; lastAt: string | null; msP50: number | null } | null;
    backtest: null | { error: string } | (MlCheck & { ms: number });
  };
}

export interface StudioBridgeStatus {
  pullConfigured: boolean;
  pushConfigured: boolean;
  studioUrl: string | null;
  pullSec: number;
  lastPullAt: string | null;
  lastOkAt: string | null;
  lastError: string | null;
  steps: Record<string, { ok: boolean; at: string; results?: number; stored?: number; error?: string; ms: number }>;
}

export interface StudioForecast { unit: string; horizonDays: number; next7: number; total: number; days: Array<{ date: string; calls: number }>; actual: Array<{ date: string; calls: number }> }
export interface StudioSurgeHour { ts: string; local: string; calls: number; p1Calls: number; typical: number | null; unusual: boolean; kind: 'surge' | 'lull' | null; score: number | null }
export interface StudioSurge { hours: StudioSurgeHour[]; unusual: number; surges: number; lulls: number; latest: StudioSurgeHour | null }
export interface StudioKpi { name: string; description: string | null; value: number | null; unit: string | null; state: 'running' | 'stopped'; health: string | null; cadenceSec: number | null; scope: string | null; lastRunAt: string | null }
export interface StudioModel { execution: string; model: string; modelFile: string; task: string; algorithm: string; target: string | null; metrics: Record<string, number>; features: number | null; trainSamples: number | null; testSamples: number | null; rows: number | null }

export interface StudioAiResponse {
  bridge: StudioBridgeStatus;
  sources?: AnalyticsSources;
  results: Partial<Record<'kpi.value' | 'forecast' | 'anomaly' | 'model' | string, StudioResult[]>>;
}
