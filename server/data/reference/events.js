/**
 * Planned mass gatherings — the input to the Events subsystem (engines/eventPlan.js).
 *
 * Each event is what an organiser's permit application would give the ambulance service:
 * where the focus is, the viewing / standing areas and how much of the crowd each holds,
 * how people leave (metro stations, bridges, car parks — with the walkway width), which
 * roads are closed and when, and the sites where an ambulance post could legally stand.
 *
 * Nothing here is a recommendation. The plan — which sites, how many ambulances, when to
 * move them — is computed by the engine from these facts plus the call history around
 * the venue (services/events.js). Coordinates are approximate and for the trial only.
 *
 * Times: `focusAt` is the moment the crowd peaks around (the fireworks, the light show,
 * the start gun). `profile` is the share of the expected attendance on site at minutes
 * relative to that moment; the engine interpolates between the points.
 */

/** The Downtown viewing areas around the Burj Khalifa and Burj Lake. */
const DOWNTOWN_ZONES = [
  { ref: 'Z-LAKE',  name: 'Burj Lake promenade (Dubai Mall waterfront)', lng: 55.2786, lat: 25.1963, areaM2: 41_500, share: 0.18 },
  { ref: 'Z-PARK',  name: 'Burj Park',                                   lng: 55.2711, lat: 25.1937, areaM2: 80_000, share: 0.16 },
  { ref: 'Z-SOUK',  name: 'Souk Al Bahar bridge & Opera plaza',          lng: 55.2758, lat: 25.1938, areaM2: 30_000, share: 0.10 },
  { ref: 'Z-BLVDN', name: 'Mohammed Bin Rashid Blvd — north',            lng: 55.2779, lat: 25.2006, areaM2: 60_000, share: 0.16 },
  { ref: 'Z-BLVDS', name: 'Mohammed Bin Rashid Blvd — south',            lng: 55.2795, lat: 25.1917, areaM2: 60_000, share: 0.14 },
  { ref: 'Z-BLVDW', name: 'Boulevard west (Old Town)',                   lng: 55.2688, lat: 25.1972, areaM2: 80_000, share: 0.12 },
  { ref: 'Z-LINK',  name: 'Burj Khalifa entrance & Metro link',          lng: 55.2733, lat: 25.2012, areaM2: 38_000, share: 0.14 },
];

const DOWNTOWN_EXITS = [
  { ref: 'X-BKMETRO', name: 'Burj Khalifa / Dubai Mall Metro', lng: 55.2697, lat: 25.2013, widthM: 12, share: 0.32 },
  { ref: 'X-BBMETRO', name: 'Business Bay Metro',              lng: 55.2606, lat: 25.1913, widthM: 10, share: 0.18 },
  { ref: 'X-FCRD',    name: 'Financial Centre Rd bridge',      lng: 55.2808, lat: 25.2052, widthM: 18, share: 0.22 },
  { ref: 'X-ZABEEL',  name: 'Dubai Mall Zabeel car parks',     lng: 55.2852, lat: 25.1992, widthM: 20, share: 0.28 },
];

/** The boulevard loop, closed to traffic for the big Downtown nights. */
const BOULEVARD_LOOP = [
  [55.2690, 25.2001], [55.2740, 25.2023], [55.2800, 25.2013], [55.2838, 25.1976], [55.2831, 25.1925],
  [55.2790, 25.1900], [55.2720, 25.1904], [55.2680, 25.1934], [55.2674, 25.1974], [55.2690, 25.2001],
];

/** Sites an ambulance post can stand on. `access`: open road, or a kept-clear emergency lane inside a closure. */
const DOWNTOWN_SITES = [
  { ref: 'S-EMAARSQ', name: 'Emaar Square forecourt',               lng: 55.2770, lat: 25.2018, access: 'emergency_lane' },
  { ref: 'S-FASHION', name: 'Dubai Mall Fashion Ave drop-off',      lng: 55.2812, lat: 25.1990, access: 'open' },
  { ref: 'S-SOUK',    name: 'Souk Al Bahar south car park',         lng: 55.2768, lat: 25.1912, access: 'open' },
  { ref: 'S-BPARK',   name: 'Burj Park service road',               lng: 55.2700, lat: 25.1926, access: 'emergency_lane' },
  { ref: 'S-BKMETRO', name: 'Burj Khalifa Metro forecourt',         lng: 55.2706, lat: 25.2024, access: 'open' },
  { ref: 'S-BBMETRO', name: 'Business Bay Metro (Al Asayel St)',    lng: 55.2617, lat: 25.1905, access: 'open' },
  { ref: 'S-FCRAMP',  name: 'Financial Centre Rd exit ramp',        lng: 55.2805, lat: 25.2045, access: 'open' },
  { ref: 'S-ZABEEL',  name: 'Dubai Mall Zabeel car park P1',        lng: 55.2852, lat: 25.1980, access: 'open' },
  { ref: 'S-MANZIL',  name: 'Boulevard west — Manzil junction',     lng: 55.2672, lat: 25.1958, access: 'emergency_lane' },
  { ref: 'S-ADDRESS', name: 'Address Downtown taxi bay',            lng: 55.2802, lat: 25.1928, access: 'open' },
];

export const EVENTS = [
  {
    ref: 'EVT-NYE27',
    name: 'New Year\'s Eve 2027 — Burj Khalifa fireworks',
    short: 'New Year\'s Eve',
    venue: 'Burj Khalifa, Downtown Dubai',
    kind: 'fireworks',
    organiser: 'Emaar Properties',
    focus: { name: 'Burj Khalifa', lng: 55.2744, lat: 25.1972 },
    focusAt: '2026-12-31T20:00:00.000Z',          // 00:00 GST on 1 January
    opensAt: '2026-12-31T12:00:00.000Z',          // 16:00 GST — the boulevard closes
    endsAt: '2026-12-31T22:30:00.000Z',           // 02:30 GST — the last trains
    attendance: 300_000,
    profile: [[-480, 0.05], [-360, 0.2], [-240, 0.45], [-120, 0.75], [-60, 0.92], [-15, 1], [5, 1], [20, 0.7], [45, 0.4], [90, 0.15], [150, 0.03]],
    egress: { fromMin: 5, toMin: 90, shareInFirst45: 0.7 },
    risks: [
      { label: 'Dense standing crowd, 8-hour wait', multiplier: 1.3 },
      { label: 'Night-time, families and tourists', multiplier: 1.15 },
    ],
    zones: DOWNTOWN_ZONES,
    exits: DOWNTOWN_EXITS,
    closures: [
      { ref: 'C-BLVD', name: 'Mohammed Bin Rashid Blvd — closed 16:00–03:00', path: BOULEVARD_LOOP },
      { ref: 'C-FCRD', name: 'Financial Centre Rd (Downtown exit) — closed 22:00–01:30', path: [[55.2805, 25.2045], [55.2812, 25.2080], [55.2822, 25.2120]] },
    ],
    sites: DOWNTOWN_SITES,
    reachM: 450,
  },
  {
    ref: 'EVT-UAEND',
    name: 'UAE National Day — Burj Khalifa light show',
    short: 'National Day',
    venue: 'Burj Khalifa, Downtown Dubai',
    kind: 'light_show',
    organiser: 'Emaar Properties',
    focus: { name: 'Burj Khalifa', lng: 55.2744, lat: 25.1972 },
    focusAt: '2026-12-02T16:00:00.000Z',          // 20:00 GST
    opensAt: '2026-12-02T13:00:00.000Z',          // 17:00 GST
    endsAt: '2026-12-02T19:00:00.000Z',           // 23:00 GST
    attendance: 120_000,
    profile: [[-180, 0.1], [-120, 0.35], [-60, 0.7], [-15, 1], [20, 1], [45, 0.6], [90, 0.25], [180, 0.05]],
    egress: { fromMin: 20, toMin: 120, shareInFirst45: 0.55 },
    risks: [
      { label: 'Standing crowd, 3-hour wait', multiplier: 1.1 },
    ],
    zones: DOWNTOWN_ZONES.filter((z) => z.ref !== 'Z-BLVDW'),
    exits: DOWNTOWN_EXITS,
    closures: [
      { ref: 'C-BLVD', name: 'Mohammed Bin Rashid Blvd — closed 17:00–23:00', path: BOULEVARD_LOOP },
    ],
    sites: DOWNTOWN_SITES,
    reachM: 450,
  },
  {
    ref: 'EVT-DRUN',
    name: 'Dubai Run 2026 — Sheikh Zayed Road',
    short: 'Dubai Run',
    venue: 'Sheikh Zayed Road → Downtown',
    kind: 'mass_run',
    organiser: 'Dubai Sports Council',
    focus: { name: 'Start line — Museum of the Future', lng: 55.2820, lat: 25.2190 },
    focusAt: '2026-11-29T02:30:00.000Z',          // 06:30 GST start gun
    opensAt: '2026-11-29T00:30:00.000Z',          // 04:30 GST
    endsAt: '2026-11-29T06:00:00.000Z',           // 10:00 GST
    attendance: 220_000,
    profile: [[-120, 0.15], [-60, 0.55], [-15, 1], [30, 1], [75, 0.8], [120, 0.45], [180, 0.15], [210, 0.05]],
    egress: { fromMin: 60, toMin: 180, shareInFirst45: 0.45 },
    risks: [
      { label: 'Physical exertion (5 km and 10 km runners)', multiplier: 1.6 },
      { label: 'Morning heat after 08:30', multiplier: 1.1 },
    ],
    route: [[55.2820, 25.2190], [55.2817, 25.2170], [55.2797, 25.2112], [55.2750, 25.2065], [55.2697, 25.2013], [55.2740, 25.2023], [55.2800, 25.2013], [55.2805, 25.2045], [55.2812, 25.2080], [55.2815, 25.2118]],
    zones: [
      { ref: 'Z-START',  name: 'Start corrals — Museum of the Future', lng: 55.2818, lat: 25.2180, areaM2: 70_000, share: 0.30 },
      { ref: 'Z-SZR',    name: 'Sheikh Zayed Rd — Financial Centre',  lng: 55.2772, lat: 25.2088, areaM2: 90_000, share: 0.20 },
      { ref: 'Z-TURN',   name: 'Downtown turn — Emaar Square',        lng: 55.2765, lat: 25.2020, areaM2: 50_000, share: 0.20 },
      { ref: 'Z-FINISH', name: 'Finish & recovery — DIFC Gate',       lng: 55.2813, lat: 25.2110, areaM2: 60_000, share: 0.30 },
    ],
    exits: [
      { ref: 'X-ETMETRO', name: 'Emirates Towers Metro',          lng: 55.2826, lat: 25.2176, widthM: 10, share: 0.35 },
      { ref: 'X-FCMETRO', name: 'Financial Centre Metro',         lng: 55.2799, lat: 25.2116, widthM: 10, share: 0.40 },
      { ref: 'X-BKMETRO', name: 'Burj Khalifa / Dubai Mall Metro', lng: 55.2697, lat: 25.2013, widthM: 12, share: 0.25 },
    ],
    closures: [
      { ref: 'C-SZR', name: 'Sheikh Zayed Rd (both ways) — closed 03:00–10:00', path: [[55.2830, 25.2205], [55.2817, 25.2170], [55.2797, 25.2112], [55.2750, 25.2065], [55.2697, 25.2013], [55.2660, 25.1975]] },
    ],
    sites: [
      { ref: 'S-MOTF',    name: 'Museum of the Future service lot',   lng: 55.2836, lat: 25.2196, access: 'open' },
      { ref: 'S-ETBUS',   name: 'Emirates Towers bus bay',            lng: 55.2834, lat: 25.2168, access: 'open' },
      { ref: 'S-DIFC',    name: 'DIFC Gate Avenue',                   lng: 55.2828, lat: 25.2118, access: 'open' },
      { ref: 'S-FCRAMP',  name: 'Financial Centre Rd exit ramp',      lng: 55.2805, lat: 25.2045, access: 'emergency_lane' },
      { ref: 'S-EMAARSQ', name: 'Emaar Square forecourt',             lng: 55.2770, lat: 25.2018, access: 'open' },
      { ref: 'S-BKMETRO', name: 'Burj Khalifa Metro forecourt',       lng: 55.2706, lat: 25.2024, access: 'open' },
      { ref: 'S-SZRMID',  name: 'SZR median crossover (km 2)',        lng: 55.2765, lat: 25.2078, access: 'emergency_lane' },
      { ref: 'S-ZABEEL',  name: 'Dubai Mall Zabeel car park P1',      lng: 55.2852, lat: 25.1980, access: 'open' },
    ],
    reachM: 500,
  },
];

export const eventByRef = (ref) => EVENTS.find((e) => e.ref === ref) ?? null;
