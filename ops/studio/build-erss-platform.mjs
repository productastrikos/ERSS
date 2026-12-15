#!/usr/bin/env node
/**
 * Builds the ERSS data model inside Astrikos Studio, so Studio — not ERSS — stores the data
 * and runs the KPIs and ML on it (ops/studio/README.md, "Platform build").
 *
 * Everything it makes is kept in one place, named so it reads as ERSS's:
 *   Asset category      Emergency Response (ERSS)
 *   Measurement category Emergency Operations
 *   Measurement profiles ERSS_<Measurement>          (keys from server/config/studio.js)
 *   Asset profiles       ERSS Response Zone · ERSS Hospital ED · ERSS Ambulance
 *   Infrastructure       Dubai Emirate (ERSS) [STATE] → Dubai (ERSS) [CITY], under the tree's root
 *   Assets               one per zone / hospital / ambulance, tagged ERSS=Dubai
 *   KPI folder + KPIs    kpi/erss: per-zone calls, P1 calls, response time, % within target;
 *                        per-hospital ED arrivals and occupancy; per-ambulance missions; calls
 *                        across the zones — with warning / critical thresholds
 *   Konnekt connector    ERSS Operations (REST → TimescaleDB, pulls /api/studio/timeseries hourly)
 *                        + one mapping per asset measurement (erss_ops.<ref>.<Measurement>)
 *
 * Idempotent: each step finds its item by name first and only creates what is missing. Ids go
 * to ops/studio/.studio-state.json under "platform", which --remove uses to take it all out.
 *
 *   node ops/studio/build-erss-platform.mjs              # asset model (categories → assets)
 *   node ops/studio/build-erss-platform.mjs --kpis       # + the KPIs, created stopped
 *   node ops/studio/build-erss-platform.mjs --connector  # + Konnekt; needs the adapter deployed and
 *                                                        #   ERSS_STUDIO_KEY, else prints what it would send
 *   node ops/studio/build-erss-platform.mjs --play       # start the KPIs (once Konnekt has data)
 *   node ops/studio/build-erss-platform.mjs --remove     # remove everything it created
 *
 * Env: STUDIO_USER / STUDIO_PASS; ERSS_ADAPTER_URL (default the live adapter) — its /scope lists
 * the zones, hospitals and fleet — or ERSS_SCOPE_FILE, a saved /scope JSON; ERSS_STUDIO_KEY.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Studio } from './studio-client.mjs';
import { studioScope } from '../../server/config/studio.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const STATE = path.join(HERE, '.studio-state.json');
const ADAPTER = (process.env.ERSS_ADAPTER_URL || 'https://erss-api.astrikos.xyz:8443/api/studio').replace(/\/$/, '');
const KEY = process.env.ERSS_STUDIO_KEY || '';
const args = process.argv.slice(2);
const flag = (f) => args.includes(f);

export const NAMES = {
  assetCategory: { name: 'Emergency Response', code: 'ERSS' },
  measurementCategory: 'Emergency Operations',
  infrastructureState: 'Dubai Emirate (ERSS)',
  infrastructure: 'Dubai (ERSS)',
  tag: { key: 'ERSS', value: 'Dubai' },
  profiles: { zone: 'ERSS Response Zone', hospital: 'ERSS Hospital ED', ambulance: 'ERSS Ambulance' },
  connector: 'ERSS Operations',
};
const mKey = (k) => `ERSS_${k}`;

const s = new Studio();
const log = (...m) => console.log(...m);
const loadState = () => (fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE, 'utf8')) : { pages: {} });
const state = loadState();
state.platform ||= {};
const P = state.platform;
const save = () => fs.writeFileSync(STATE, JSON.stringify(state, null, 2));

/** Find by a predicate among `list`, else create with `body`; record the id under P[slot]. */
async function ensure(slot, listPath, match, createPath, body) {
  const rows = await s.all(listPath);
  let row = rows.find(match);
  if (row) log(`  = ${slot}: exists (${row.id})`);
  else { row = await s.post(createPath, body); log(`  + ${slot}: created (${row.id})`); }
  P[slot] = row.id; save();
  return row;
}

// ── Removal ──────────────────────────────────────────────────────────────────

async function removeAll() {
  const del = async (p, id) => { if (!id) return; try { await s.del(`${p}${id}/`); log('  - deleted', p, id); } catch (e) { if (e.status !== 404) log('  ! could not delete', p, id, e.message.slice(0, 160)); } };
  for (const id of Object.values(P.kpis || {})) {
    // Studio gives every KPI a runner flow (kpi/kpi-runner-…); this removes the KPI with it.
    await s.post(`/api/api/kpis/${id}/stop/`).catch(() => {});
    await s.post(`/api/api/kpis/${id}/delete-with-dependents/`).then(() => log('  - deleted KPI', id)).catch(() => del('/api/api/kpis/', id));
  }
  await del('/api/api/prefixes/', P.kpiFolder);
  if (P.mappings?.length) for (const id of P.mappings) await del('/api/api/konnekt/mappings/', id);
  await del('/api/api/konnekt/connectors/', P.connector);
  for (const id of Object.values(P.assets || {})) await del('/api/api/assets/', id);
  for (const k of ['profile_zone', 'profile_hospital', 'profile_ambulance']) await del('/api/api/asset-profiles/', P[k]);
  for (const id of Object.values(P.measurements || {})) await del('/api/api/measurement-profiles/', id);
  await del('/api/api/infrastructures/', P.infrastructure);
  await del('/api/api/infrastructures/', P.infrastructureState);
  await del('/api/api/measurement-categories/', P.measurementCategory);
  await del('/api/api/asset-profile-categories/', P.assetCategory);
  for (const id of Object.values(P.units || {})) await del('/api/api/measurement-units/', id);
  state.platform = {}; save();
}

// ── Build ────────────────────────────────────────────────────────────────────

async function scope() {
  try {
    const r = await fetch(`${ADAPTER}/scope`, { headers: KEY ? { 'X-Studio-Key': KEY } : {} });
    if (r.ok) return r.json();
  } catch { /* fall through */ }
  if (!process.env.ERSS_SCOPE_FILE) throw new Error(`ERSS adapter ${ADAPTER}/scope not reachable; set ERSS_SCOPE_FILE to a saved /scope JSON`);
  return JSON.parse(fs.readFileSync(process.env.ERSS_SCOPE_FILE, 'utf8'));
}

async function build() {
  const sc = await scope();
  log(`Scope: ${sc.zones.length} zones, ${sc.hospitals.length} hospitals, ${sc.fleet.length} ambulances`);

  log('Categories');
  const assetCat = await ensure('assetCategory', '/api/api/asset-profile-categories/', (c) => c.code === NAMES.assetCategory.code,
    '/api/api/asset-profile-categories/', { ...NAMES.assetCategory, description: 'ERSS Dubai — emergency response zones, hospital EDs and ambulances.' });
  const measCat = await ensure('measurementCategory', '/api/api/measurement-categories/', (c) => c.name === NAMES.measurementCategory,
    '/api/api/measurement-categories/', { name: NAMES.measurementCategory, description: 'ERSS operational time series: calls, response times, ED load, missions.' });

  log('Units');
  P.units ||= {};
  const units = new Map((await s.all('/api/api/measurement-units/')).map((u) => [u.technical_unit, u]));
  for (const u of ['calls', 's', '%']) {
    let row = units.get(u);
    if (!row) { row = await s.post('/api/api/measurement-units/', { technical_unit: u, si_unit: u, description: u === 'calls' ? 'Count of emergency calls / incidents' : null }); P.units[u] = row.id; log(`  + unit ${u}`); }
    units.set(u, row);
  }
  save();

  log('Measurement profiles');
  P.measurements ||= {};
  const existing = new Map((await s.all('/api/api/measurement-profiles/')).map((m) => [m.key, m]));
  const measId = {};
  for (const [kind, list] of Object.entries(sc.measurements)) {
    for (const m of list) {
      const key = mKey(m.key);
      let row = existing.get(key);
      if (!row) {
        row = await s.post('/api/api/measurement-profiles/', {
          key, short_description: m.description, long_description: `${m.description} (ERSS ${kind}).`,
          unit_id: units.get(m.unit).id, category_id: measCat.id, data_type: 'FLOAT', version: '1.0',
        });
        P.measurements[key] = row.id; log(`  + ${key}`);
      }
      // The API takes unit_id / category_id; unit / category are read-only and dropped silently.
      if (row.unit?.id !== units.get(m.unit).id || row.category?.id !== measCat.id) {
        row = await s.patch(`/api/api/measurement-profiles/${row.id}/`, { unit_id: units.get(m.unit).id, category_id: measCat.id });
        log(`  ~ ${key}: unit / category set`);
      }
      existing.set(key, row); measId[m.key] = row.id;
    }
  }
  save();

  log('Asset profiles');
  const profiles = {};
  for (const kind of ['zone', 'hospital', 'ambulance']) {
    profiles[kind] = await ensure(`profile_${kind}`, '/api/api/asset-profiles/', (p) => p.name === NAMES.profiles[kind], '/api/api/asset-profiles/', {
      name: NAMES.profiles[kind], category_id: assetCat.id, measurements: sc.measurements[kind].map((m) => measId[m.key]),
      manufacturer: 'DCAS', model: 'ERSS', version: '1.0',
      short_description: { zone: 'An ERSS response zone (community)', hospital: 'A hospital emergency department receiving ERSS patients', ambulance: 'An ERSS trial-fleet ambulance' }[kind],
      long_description: 'Created by ops/studio/build-erss-platform.mjs from server/config/studio.js.',
    });
  }

  for (const kind of ['zone', 'hospital', 'ambulance']) {
    if (profiles[kind].category?.id === assetCat.id) continue;
    profiles[kind] = await s.patch(`/api/api/asset-profiles/${profiles[kind].id}/`, { category_id: assetCat.id });
    log(`  ~ ${NAMES.profiles[kind]}: category set`);
  }

  log('Infrastructure');
  const tree = await s.all('/api/api/infrastructures/');
  const root = tree.find((i) => !i.parent_id && i.type === 'COUNTRY') || null;
  // Studio's tree is Country → State → City: ERSS gets its own State branch under the root.
  const emirate = await ensure('infrastructureState', '/api/api/infrastructures/', (i) => i.name === NAMES.infrastructureState, '/api/api/infrastructures/', {
    name: NAMES.infrastructureState, type: 'STATE', parent_id: root?.id ?? null, description: 'ERSS Dubai — the emirate.', geo_ref: { lat: 25.15, lng: 55.3 },
  });
  const infra = await ensure('infrastructure', '/api/api/infrastructures/', (i) => i.name === NAMES.infrastructure, '/api/api/infrastructures/', {
    name: NAMES.infrastructure, type: 'CITY', parent_id: emirate.id, description: 'ERSS Dubai — the emergency response operating area.',
    geo_ref: { lat: 25.15, lng: 55.3 },
  });

  log('Assets');
  P.assets ||= {};
  const assets = await s.all('/api/api/assets/');
  const want = [
    ...sc.zones.map((z) => ({ kind: 'zone', ref: z.ref, name: `${z.name} (${z.ref})`, geo: { lat: z.lat, lng: z.lng }, meta: { ref: z.ref, zone_class: z.class } })),
    ...sc.hospitals.map((h) => ({ kind: 'hospital', ref: h.ref, name: `${h.name} ED (${h.ref})`, geo: h.lat ? { lat: h.lat, lng: h.lng } : null, meta: { ref: h.ref, ed_beds: h.ed_beds } })),
    ...sc.fleet.map((u) => ({ kind: 'ambulance', ref: u, name: `Ambulance ${u}`, geo: null, meta: { ref: u } })),
  ];
  for (const w of want) {
    // The API takes profile_id / infrastructure_id (profile / infrastructure are read-only).
    const body = { name: w.name, profile_id: profiles[w.kind].id, infrastructure_id: infra.id, geo_ref: w.geo };
    let row = assets.find((a) => a.asset_tag === `ERSS-${w.ref}` || a.name === w.name);
    if (!row) {
      row = await s.post('/api/api/assets/', { ...body, asset_tag: `ERSS-${w.ref}`, metadata: { source: 'ERSS', ...w.meta }, description: `ERSS ${w.kind} ${w.ref}`, version: '1.0' });
      log(`  + ${w.name}`);
    }
    const profileId = typeof row.profile === 'object' ? row.profile?.id : row.profile;
    const infraId = typeof row.infrastructure === 'object' ? row.infrastructure?.id : row.infrastructure;
    if (profileId !== body.profile_id || infraId !== body.infrastructure_id) {
      await s.put(`/api/api/assets/${row.id}/`, body);
      log(`  ~ ${w.name}: profile / location set`);
    }
    P.assets[w.ref] = row.id;
  }
  save();
  log(`  ${want.length} assets in place`);

  log('Tags');
  try {
    const tags = await s.get('/api/api/tags/?page_size=500');
    const list = Array.isArray(tags) ? tags : tags.results || [];
    let tag = list.find((t) => t.key === NAMES.tag.key && t.value === NAMES.tag.value);
    if (!tag) tag = await s.post('/api/api/tags/', { ...NAMES.tag, tag_type: 'user' });
    P.tag = tag.id; save();
    const append = { mode: 'append', tag_ids: [tag.id] };
    for (const id of Object.values(P.assets)) await s.patch(`/api/api/assets/${id}/tags/`, append);
    for (const id of [P.infrastructureState, P.infrastructure]) await s.patch(`/api/api/infrastructures/${id}/tags/`, append);
    log(`  tagged ${NAMES.tag.key}=${NAMES.tag.value}`);
  } catch (e) { log('  ! tagging skipped:', e.message.slice(0, 200)); }

  return { sc, measId, profiles, infra };
}

// ── KPIs (kpi/erss) ──────────────────────────────────────────────────────────

const DAY = 86_400;
/** Per-asset KPIs run once per asset of the profile; `thresholds` colour them in Studio. */
export const KPIS = [
  { name: 'ERSS · Zone calls, last 24 h', profile: 'zone', unit: 'calls', vars: [['calls', 'sum', 'Calls', DAY]], expr: 'calls',
    description: 'Emergency calls received in the zone over the last 24 hours.' },
  { name: 'ERSS · Zone P1 calls, last 24 h', profile: 'zone', unit: 'calls', vars: [['p1', 'sum', 'P1Calls', DAY]], expr: 'p1',
    description: 'Priority 1 (life-threatening) calls in the zone over the last 24 hours.' },
  { name: 'ERSS · Zone response time, last 24 h', profile: 'zone', unit: 's', vars: [['p50', 'avg', 'ResponseP50Sec', DAY]], expr: 'p50',
    description: 'Average of the hourly median call-to-scene times in the zone over the last 24 hours.',
    thresholds: [{ name: 'over 8 min', threshold_type: 'max', value: 480, severity: 'warning' }, { name: 'over 12 min', threshold_type: 'max', value: 720, severity: 'critical' }] },
  { name: 'ERSS · Zone within target, last 24 h', profile: 'zone', unit: '%', vars: [['wt', 'avg', 'WithinTargetPct', DAY]], expr: 'wt',
    description: 'Share of the zone\'s calls reached within their priority target over the last 24 hours.',
    thresholds: [{ name: 'below 90%', threshold_type: 'min', value: 90, severity: 'warning' }, { name: 'below 80%', threshold_type: 'min', value: 80, severity: 'critical' }] },
  { name: 'ERSS · ED arrivals, last 24 h', profile: 'hospital', unit: 'calls', vars: [['arr', 'sum', 'EdArrivals', DAY]], expr: 'arr',
    description: 'Ambulance patients delivered to the emergency department over the last 24 hours.' },
  { name: 'ERSS · ED occupancy', profile: 'hospital', unit: '%', vars: [['occ', 'last', 'EdOccupancyPct', 2 * 3600]], expr: 'occ',
    description: 'Emergency-department beds occupied, latest reading.',
    thresholds: [{ name: 'over 85%', threshold_type: 'max', value: 85, severity: 'warning' }, { name: 'over 95%', threshold_type: 'max', value: 95, severity: 'critical' }] },
  { name: 'ERSS · Ambulance missions, last 24 h', profile: 'ambulance', unit: 'calls', vars: [['m', 'sum', 'Missions', DAY]], expr: 'm',
    description: 'Incidents the ambulance was assigned over the last 24 hours.' },
  { name: 'ERSS · Calls across zones, last 24 h', across: 'zone', unit: 'calls', measurement: 'Calls', window: DAY,
    description: 'Emergency calls over the last 24 hours, summed across the ERSS response zones.' },
];

async function kpis(sc) {
  log('KPI folder');
  const prefixes = await s.all('/api/api/prefixes/?type=kpi');
  const root = prefixes.find((p) => p.full_name === 'kpi');
  const folder = prefixes.find((p) => p.full_name === 'kpi/erss')
    || await s.post('/api/api/prefixes/?type=kpi', { name: 'erss', parent: root.id });
  P.kpiFolder = folder.id; save();
  log(`  kpi/erss (${folder.id})`);

  log('KPIs');
  P.kpis ||= {};
  const existing = await s.all('/api/api/kpis/');
  for (const k of KPIS) {
    let body;
    if (k.across) {
      const refs = sc.zones.map((z) => z.ref);
      const vars = refs.map((ref, i) => ({ name: `z${i + 1}`, asset_id: P.assets[ref], aggregation: 'sum', source_type: 'asset_measurement', window_seconds: k.window, measurement_key: mKey(k.measurement) }));
      body = { asset_scope: 'single', asset_profile_id: null, asset_ids: [],
        formula_definition: { version: 1, output: { unit: k.unit, label: k.name.replace('ERSS · ', '') }, expression: vars.map((v) => v.name).join(' + '), variables: vars } };
    } else {
      const ids = Object.entries(P.assets).filter(([ref]) => (k.profile === 'zone' ? /^Z-/ : k.profile === 'hospital' ? /^HOS-/ : /^(AMB|MICU)-/).test(ref)).map(([, id]) => id);
      body = { asset_scope: 'profile', asset_profile_id: P[`profile_${k.profile}`], asset_ids: ids,
        formula_definition: { version: 1, output: { unit: k.unit, label: k.name.replace('ERSS · ', '') }, expression: k.expr,
          variables: k.vars.map(([name, aggregation, m, window]) => ({ name, aggregation, source_type: 'asset_measurement', window_seconds: window, measurement_key: mKey(m) })) } };
    }
    let row = existing.find((x) => x.name === k.name);
    if (!row) {
      row = await s.post('/api/api/kpis/', { name: k.name, description: k.description, prefix: folder.id, cadence_seconds: 3600, ...body });
      log(`  + ${k.name}`);
    } else log(`  = ${k.name}`);
    P.kpis[k.name] = row.id; save();
    if (k.thresholds) {
      const have = await s.get(`/api/api/kpis/${row.id}/thresholds/`).then((r) => (Array.isArray(r) ? r : r.results || [])).catch(() => []);
      for (const t of k.thresholds) {
        const name = `ERSS · ${k.name.replace('ERSS · ', '').replace(/, last 24 h$/, '')} ${t.name}`;
        if (have.some((h) => h.name === name)) continue;
        await s.post(`/api/api/kpis/${row.id}/thresholds/`, { name, threshold_type: t.threshold_type, value: t.value, severity: t.severity, is_active: true });
        log(`    threshold: ${name}`);
      }
    }
  }
}

async function play() {
  for (const [name, id] of Object.entries(P.kpis || {})) {
    const r = await s.post(`/api/api/kpis/${id}/play/`).catch((e) => ({ error: e.message.slice(0, 160) }));
    log(`  ▶ ${name}`, r?.error ? `— ${r.error}` : '');
  }
}

// ── Konnekt: Studio pulls ERSS's hourly time series ────────────────────────────

async function connector(sc) {
  const config = {
    source: { base_url: ADAPTER, auth_type: 'api_key', auth_header: 'X-Studio-Key', auth_value: KEY || '<ERSS_STUDIO_KEY>', timestamp_column: 'ts' },
    endpoints: [{
      name: sc.table, path: '/timeseries', destination_table: sc.table, data_path: 'data',
      primary_key: ['key'], timestamp_column: 'ts', value_field: 'value', incremental: true, incremental_param: 'since',
      pagination: { type: 'page', page_param: 'page', page_size_param: 'page_size', page_size: 5000 },
      columns: { ts: { data_type: 'timestamp', nullable: false }, key: { data_type: 'text', nullable: false }, value: { data_type: 'double', nullable: false } },
    }],
  };
  const measIds = new Map((await s.all('/api/api/measurement-profiles/')).map((m) => [m.key, m.id]));
  const kindOf = (ref) => (/^Z-/.test(ref) ? 'zone' : /^HOS-/.test(ref) ? 'hospital' : 'ambulance');
  const mappings = Object.entries(P.assets).flatMap(([ref, asset]) => sc.measurements[kindOf(ref)].map((m) => ({
    source_tag: `${sc.table}.${ref}.${m.key}`, asset, measurement: measIds.get(mKey(m.key)), enabled: true,
  })));

  const probe = await fetch(`${ADAPTER}/scope`, { headers: KEY ? { 'X-Studio-Key': KEY } : {} }).then((r) => r.status).catch(() => 0);
  if (!KEY || probe !== 200) {
    log(`Konnekt: not created — ${ADAPTER}/scope answers ${probe || 'nothing'}${KEY ? '' : ' and ERSS_STUDIO_KEY is not set'}.`);
    log('Deploy the adapter and set STUDIO_API_KEY on the ERSS server (README, "Go live"), then rerun with --connector.');
    log(`It would create "${NAMES.connector}" (rest-api-to-timescale) and ${mappings.length} mappings, e.g. ${mappings[0].source_tag}.`);
    return;
  }
  log('Konnekt');
  const list = await s.all('/api/api/konnekt/connectors/');
  let c = list.find((x) => x.name === NAMES.connector);
  if (!c) { c = await s.post('/api/api/konnekt/connectors/', { name: NAMES.connector, fk_type: 'rest-api-to-timescale', config }); log(`  + connector ${c.id}`); }
  else { await s.patch(`/api/api/konnekt/connectors/${c.id}/`, { config }); log(`  = connector ${c.id} (config refreshed)`); }
  P.connector = c.id; save();
  const have = new Set((await s.all(`/api/api/konnekt/mappings/?connector=${c.id}`)).filter((m) => m.connector === c.id).map((m) => m.source_tag));
  const todo = mappings.filter((m) => !have.has(m.source_tag)).map((m) => ({ ...m, connector: c.id }));
  if (todo.length) {
    const r = await s.post('/api/api/konnekt/mappings/bulk/', { mappings: todo });
    P.mappings = [...new Set([...(P.mappings || []), ...(r.results || r).map((x) => x.id)])]; save();
  }
  log(`  ${mappings.length} mappings (${todo.length} new)`);
}

await s.login();
if (flag('--remove')) { await removeAll(); log('Removed.'); process.exit(0); }
const { sc } = await build();
if (flag('--kpis')) await kpis(sc);
if (flag('--connector')) await connector(sc);
if (flag('--play')) await play();
log('\nDone.');
