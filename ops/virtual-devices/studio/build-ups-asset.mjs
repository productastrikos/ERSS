// Builds the virtual UPS in Studio, the way build-erss-platform.mjs builds the ERSS assets:
//   measurement category "ERSS Facility Equipment", one measurement per register (ERSS_UPS_<tag>),
//   asset profile "ERSS DC UPS", asset ERSS-UPS-01 at the Medic 22 station (DSO Station) under
//   Dubai (ERSS), tag ERSS=Dubai, and one Konnekt mapping per tag on the IoT engine's ingestion
//   connector (ts_kv_telemetry.ERSS-UPS-01.<tag> → asset / measurement). Idempotent.
//
//   node ops/virtual-devices/studio/build-ups-asset.mjs
//
// Credentials: STUDIO_USER / STUDIO_PASS, else STUDIO_BRIDGE_USER / STUDIO_BRIDGE_PASS from server/.env.

import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Studio } from '../../studio/studio-client.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const manifest = JSON.parse(readFileSync(join(here, '../manifests/dc-ups-48v-10kw.json'), 'utf8'));
const state = JSON.parse(readFileSync(join(here, '../../studio/.studio-state.json'), 'utf8')).platform;

const DEVICE = 'ERSS-UPS-01';
const INGESTION = 'Real Time IoT Engine Ingestion';   // the IoT engine → Studio connector
const SOURCE_TABLE = 'ts_kv_telemetry';
const SITE = { lat: 25.1250, lng: 55.3820 };          // DSO Station, Medic 22 (server/data/reference/facilities.js)
const UNIT = { V: 'V', Hz: 'Hz', '%': '%', kW: 'kW', '°C': 'degC', min: 'min', '': 'state', bits: 'bits', s: 's' };
const mkey = (tag) => `ERSS_UPS_${tag}`;

function envFile() {
  const p = join(here, '../../../server/.env');
  if (!existsSync(p)) return {};
  return Object.fromEntries(readFileSync(p, 'utf8').split(/\r?\n/)
    .map((l) => l.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/)).filter(Boolean)
    .map(([, k, v]) => [k, v.replace(/^["']|["']$/g, '')]));
}
const env = envFile();
const s = new Studio();
await s.login(process.env.STUDIO_USER || env.STUDIO_BRIDGE_USER, process.env.STUDIO_PASS || env.STUDIO_BRIDGE_PASS);
const log = (...m) => console.log(...m);
log(`signed in to ${s.base}`);

async function ensure(label, list, match, create) {
  const row = (await s.all(list)).find(match);
  if (row) { log(`  = ${label}`); return row; }
  const made = await s.post(list, create);
  log(`  + ${label}`);
  return made;
}

// 1. Measurement category and units
const cat = await ensure('measurement category ERSS Facility Equipment', '/api/api/measurement-categories/',
  (c) => c.name === 'ERSS Facility Equipment',
  { name: 'ERSS Facility Equipment', description: 'Equipment at ERSS sites (stations, hospitals): power, HVAC, medical gas. Fed by the virtual device lab.' });
const units = new Map((await s.all('/api/api/measurement-units/')).map((u) => [u.technical_unit, u]));
for (const r of manifest.registers) {
  const u = UNIT[r.unit ?? ''];
  if (!units.has(u)) {
    units.set(u, await s.post('/api/api/measurement-units/', { technical_unit: u, si_unit: u, description: r.unit === '' ? 'Enumerated state' : null }));
    log(`  + unit ${u}`);
  }
}

// 2. One measurement per register
const measurements = new Map((await s.all('/api/api/measurement-profiles/')).map((m) => [m.key, m]));
const measId = {};
for (const r of manifest.registers) {
  const key = mkey(r.name);
  let row = measurements.get(key);
  if (!row) {
    const extra = r.enum ? ` States: ${Object.entries(r.enum).map(([k, v]) => `${k} ${v}`).join(', ')}.`
      : r.bits ? ` Bits: ${Object.entries(r.bits).map(([k, v]) => `${k} ${v}`).join(', ')}.` : '';
    row = await s.post('/api/api/measurement-profiles/', {
      key, short_description: r.description, long_description: `${r.description} (ERSS DC UPS, Modbus register ${r.address}).${extra}`,
      unit_id: units.get(UNIT[r.unit ?? '']).id, category_id: cat.id, data_type: 'FLOAT', version: '1.0',
    });
    log(`  + measurement ${key}`);
  }
  measId[r.name] = row.id;
}

// 3. Asset profile
const ident = manifest.identity;
let profile = await ensure('asset profile ERSS DC UPS', '/api/api/asset-profiles/', (p) => p.name === 'ERSS DC UPS', {
  name: 'ERSS DC UPS', category_id: state.assetCategory, measurements: Object.values(measId),
  manufacturer: ident.vendor_name, model: ident.model_name, version: ident.revision,
  short_description: '48 V DC UPS at an ERSS station (radio, network and dispatch equipment)',
  long_description: manifest.description,
});
const have = new Set((profile.measurements || []).map((m) => (typeof m === 'object' ? m.id : m)));
if (Object.values(measId).some((id) => !have.has(id))) {
  profile = await s.patch(`/api/api/asset-profiles/${profile.id}/`, { measurements: Object.values(measId), category_id: state.assetCategory });
  log('  ~ asset profile measurements set');
}

// 4. The asset at Medic 22's station
const assets = await s.all('/api/api/assets/');
let asset = assets.find((a) => a.asset_tag === DEVICE || a.name === DEVICE);
const body = { name: DEVICE, profile_id: profile.id, infrastructure_id: state.infrastructure, geo_ref: SITE };
if (!asset) {
  asset = await s.post('/api/api/assets/', {
    ...body, asset_tag: DEVICE, version: '1.0',
    description: 'DC UPS, DSO Station (Medic 22). Virtual device on 192.168.0.166, Modbus TCP 15021, uplinked to the IoT engine.',
    metadata: { source: 'ERSS virtual device lab', station: 'DSO Station', unit: 'AMB-122 (Medic 22)', catalogue_id: manifest.catalogue_id, modbus: '192.168.0.166:15021' },
  });
  log(`  + asset ${DEVICE} (${asset.id})`);
} else {
  await s.put(`/api/api/assets/${asset.id}/`, body);
  log(`  = asset ${DEVICE} (${asset.id})`);
}
if (state.tag) {
  await s.patch(`/api/api/assets/${asset.id}/tags/`, { tag_ids: [state.tag], mode: 'append' }).catch(() => {});
}

// 5. Konnekt mappings on the IoT engine's ingestion connector
const conn = (await s.all('/api/api/konnekt/connectors/')).find((c) => c.name === INGESTION);
if (!conn) throw new Error(`No connector "${INGESTION}"`);
const tags = await s.get(`/api/api/konnekt/connectors/${conn.id}/tags/`);
const arrived = new Set((tags.results ?? tags).filter((t) => String(t).includes(`.${DEVICE}.`)));
const existing = new Set((await s.all(`/api/api/konnekt/mappings/?connector=${conn.id}`))
  .filter((m) => m.connector === conn.id).map((m) => m.source_tag));
const todo = manifest.registers
  .map((r) => ({ source_tag: `${SOURCE_TABLE}.${DEVICE}.${r.name}`, asset: asset.id, measurement: measId[r.name], enabled: true, connector: conn.id }))
  .filter((m) => !existing.has(m.source_tag));
if (todo.length) await s.post('/api/api/konnekt/mappings/bulk/', { mappings: todo });
log(`  ${manifest.registers.length} mappings (${todo.length} new); tags already arriving: ${arrived.size}`);

// Map what has already arrived, so the asset shows values without waiting for the next batch.
const run = await s.post(`/api/api/konnekt/connectors/${conn.id}/run-mapping/`, {}).catch((e) => ({ error: e.message.slice(0, 200) }));
log('  run-mapping:', JSON.stringify(run).slice(0, 300));
log(`\nStudio: Asset Inventory → Assets → ${DEVICE}`);
