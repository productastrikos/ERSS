// Builds the ERSS command centre's power and communications circuit in Studio, from the same
// sources the devices and the site gateway use (manifests + gateway/connectors/*.json):
//
//   measurements   one per telemetry key, prefixed per kind (ERSS_GEN_, ERSS_MTR_, ERSS_CCUPS_, ERSS_SBC_, ERSS_TBS_)
//   asset profiles one per kind, carrying the real make and model
//   assets         ERSS-CC-GEN-01 … ERSS-CC-TBS-01 at the command centre (DCAS HQ, Warsan), tag ERSS=Dubai
//   mappings       ts_kv_telemetry.<device>.<key> on the IoT engine's ingestion connector
//   relationships  FEEDS: generator/ATS → LT panel → UPS → 112 gateway, TETRA base station
//   saved graph    "ERSS · Command centre power" (functional view, downstream from the generator)
//
//   node ops/virtual-devices/studio/build-cc-circuit.mjs            create or update (idempotent)
//   node ops/virtual-devices/studio/build-cc-circuit.mjs --show     assets, relationships, impact of the generator
//
// Credentials: STUDIO_USER / STUDIO_PASS, else STUDIO_BRIDGE_USER / STUDIO_BRIDGE_PASS from server/.env.

import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Studio } from '../../studio/studio-client.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const read = (p) => JSON.parse(readFileSync(join(here, '..', p), 'utf8'));
const state = JSON.parse(readFileSync(join(here, '../../studio/.studio-state.json'), 'utf8')).platform;
const log = (...m) => console.log(...m);
const flag = (f) => process.argv.includes(f);

const INGESTION = 'Real Time IoT Engine Ingestion';
const SOURCE_TABLE = 'ts_kv_telemetry';
const SITE = { lat: 25.1680, lng: 55.4090 };    // DCAS Headquarters, Warsan (server/data/reference/facilities.js)
const CATEGORY = 'ERSS Facility Equipment';

export const DEVICES = [
  { tag: 'ERSS-CC-GEN-01', manifest: 'manifests/dse-7320-amf.json', prefix: 'ERSS_GEN_', profile: 'ERSS CC Generator (DSE7320 AMF)',
    name: 'Command centre standby generator (ERSS-CC-GEN-01)', what: '250 kW standby diesel generator with its auto mains failure controller and transfer switch' },
  { tag: 'ERSS-CC-MTR-01', manifest: 'manifests/pm5560-lt-panel.json', prefix: 'ERSS_MTR_', profile: 'ERSS CC LT Panel Meter (PM5560)',
    name: 'Command centre LT panel incomer (ERSS-CC-MTR-01)', what: 'incomer power meter on the main LT distribution board' },
  { tag: 'ERSS-CC-UPS-01', manifest: 'manifests/apc-srt10k.json', prefix: 'ERSS_CCUPS_', profile: 'ERSS CC Comms UPS (APC SRT10K)',
    name: 'Command centre comms UPS (ERSS-CC-UPS-01)', what: '10 kVA online UPS for the 112 gateway, TETRA base station and CAD servers' },
  { tag: 'ERSS-CC-SBC-01', manifest: 'manifests/mediant-1000-112.json', prefix: 'ERSS_SBC_', profile: 'ERSS CC 112 Gateway (Mediant 1000)',
    name: 'Command centre 112 call gateway (ERSS-CC-SBC-01)', what: '112 E1 PRI trunks to SIP for the call-handling platform' },
  { tag: 'ERSS-CC-TBS-01', manifest: 'manifests/tetra-bs.json', prefix: 'ERSS_TBS_', profile: 'ERSS CC TETRA Base Station',
    name: 'Command centre TETRA base station (ERSS-CC-TBS-01)', what: 'TETRA radio site for the ambulance crews' },
];
export const FEEDS = [
  ['ERSS-CC-GEN-01', 'ERSS-CC-MTR-01'], ['ERSS-CC-MTR-01', 'ERSS-CC-UPS-01'],
  ['ERSS-CC-UPS-01', 'ERSS-CC-SBC-01'], ['ERSS-CC-UPS-01', 'ERSS-CC-TBS-01'],
];
const GRAPH = 'ERSS · Command centre power';
const UNIT = { V: 'V', Hz: 'Hz', '%': '%', kW: 'kW', W: 'W', kVA: 'kVA', kWh: 'kWh', A: 'A', '°C': 'degC', s: 's', rpm: 'rpm',
  kPa: 'kPa', VA: 'VA', dBm: 'dBm', bits: 'bits', codes: 'codes', '': 'state', count: 'count', ticks: 'ticks' };

/** Telemetry keys per device as the site gateway publishes them, with unit and description. */
function keysOf(d) {
  const m = read(d.manifest);
  const mb = read('gateway/connectors/modbus.json').master.slaves.find((x) => x.deviceName === d.tag);
  if (mb) {
    const reg = Object.fromEntries(m.registers.map((r) => [r.name, r]));
    return mb.timeseries.map((t) => ({ key: t.tag, unit: reg[t.tag].unit ?? '',
      desc: `${reg[t.tag].description} (${m.identity.vendor_name} ${m.identity.model_name}, register ${reg[t.tag].doc_register})` }));
  }
  const sn = read('gateway/connectors/snmp.json').devices.find((x) => x.deviceName === d.tag);
  const obj = Object.fromEntries(m.protocol.snmp.objects.map((o) => [o.key, o]));
  return sn.telemetry.map((t) => {
    if (t.key === 'sys_uptime_ticks') return { key: t.key, unit: 'ticks', desc: 'sysUpTime (SNMPv2-MIB), hundredths of a second since boot' };
    if (t.key.startsWith('if_')) return { key: t.key, unit: '', desc: `ifOperStatus ${t.oid.split('.').pop()} (IF-MIB): 1 up, 2 down` };
    const o = obj[t.key];
    const unit = /calls|trunks|channels|radios|carriers/.test(t.key) ? 'count' : t.key.endsWith('_dbm') ? 'dBm' : t.key.endsWith('_c') ? '°C' : '';
    return { key: t.key, unit, desc: `${o.name} (SNMP ${t.oid})` };
  });
}

function envFile() {
  const p = join(here, '../../../server/.env');
  if (!existsSync(p)) return {};
  return Object.fromEntries(readFileSync(p, 'utf8').split(/\r?\n/)
    .map((l) => l.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/)).filter(Boolean)
    .map(([, k, v]) => [k, v.replace(/^["']|["']$/g, '')]));
}

async function main() {
  const env = envFile();
  const s = new Studio();
  await s.login(process.env.STUDIO_USER || env.STUDIO_BRIDGE_USER, process.env.STUDIO_PASS || env.STUDIO_BRIDGE_PASS);
  log(`signed in to ${s.base}`);
  // Studio keeps the name as the asset tag; the reference is the part in brackets, as ERSS reads it.
  const ref = (a) => (String(a.name ?? '').match(/\(([^()]+)\)\s*$/) ?? [])[1] ?? a.asset_tag;
  const assetsNow = async () => new Map((await s.all('/api/api/assets/')).map((a) => [ref(a), a]));

  if (flag('--show')) {
    const assets = await assetsNow();
    for (const d of DEVICES) {
      const a = assets.get(d.tag);
      if (!a) { log(`- ${d.tag}: not built`); continue; }
      const rel = await s.get(`/api/api/assets/${a.id}/relationships/?page_size=100`);
      log(`- ${a.name}: ${(rel.results ?? []).map((r) => `${r.source_asset?.name ?? r.source_infrastructure?.name} ${r.relationship_type.code} ${r.target_asset?.name ?? r.target_infrastructure?.name}`).join('; ')}`);
    }
    const gen = assets.get('ERSS-CC-GEN-01');
    if (gen) log('impact of the generator:', JSON.stringify(await s.get(`/api/api/assets/${gen.id}/impact/`).catch((e) => e.message)).slice(0, 1500));
    return;
  }

  const ensure = async (label, list, match, create) => {
    const row = (await s.all(list)).find(match);
    if (row) return row;
    const made = await s.post(list, create);
    log(`  + ${label}`);
    return made;
  };

  // 1. category and units
  const cat = await ensure(`measurement category ${CATEGORY}`, '/api/api/measurement-categories/', (c) => c.name === CATEGORY,
    { name: CATEGORY, description: 'Equipment at ERSS sites (stations, hospitals, command centre): power, comms, HVAC. Fed by the virtual device lab.' });
  const units = new Map((await s.all('/api/api/measurement-units/')).map((u) => [u.technical_unit, u]));
  const unitId = async (u) => {
    const t = UNIT[u] ?? u;
    if (!units.has(t)) {
      units.set(t, await s.post('/api/api/measurement-units/', { technical_unit: t, si_unit: t, description: t === 'state' ? 'Enumerated state' : null }));
      log(`  + unit ${t}`);
    }
    return units.get(t).id;
  };

  const measurements = new Map((await s.all('/api/api/measurement-profiles/')).map((m) => [m.key, m]));
  const conn = (await s.all('/api/api/konnekt/connectors/')).find((c) => c.name === INGESTION);
  if (!conn) throw new Error(`No connector "${INGESTION}"`);
  const mapped = new Set((await s.all(`/api/api/konnekt/mappings/?connector=${conn.id}`)).filter((m) => m.connector === conn.id).map((m) => m.source_tag));
  let assets = await assetsNow();

  for (const d of DEVICES) {
    const m = read(d.manifest);
    const ident = m.identity;
    log(`${d.tag}  ${ident.vendor_name} ${ident.model_name}`);
    // 2. measurements
    const measId = {};
    for (const k of keysOf(d)) {
      const key = d.prefix + k.key;
      let row = measurements.get(key);
      if (!row) {
        row = await s.post('/api/api/measurement-profiles/', {
          key, short_description: k.desc.slice(0, 200), long_description: k.desc, unit_id: await unitId(k.unit),
          category_id: cat.id, data_type: 'FLOAT', version: '1.0',
        });
        measurements.set(key, row);
        log(`  + measurement ${key}`);
      }
      measId[k.key] = row.id;
    }
    // 3. profile: the real make and model
    let profile = await ensure(`asset profile ${d.profile}`, '/api/api/asset-profiles/', (p) => p.name === d.profile, {
      name: d.profile, category_id: state.assetCategory, measurements: Object.values(measId),
      manufacturer: ident.vendor_name, model: ident.model_name, version: ident.revision,
      short_description: `${ident.vendor_name} ${ident.model_name}: ${d.what}`.slice(0, 250), long_description: m.description,
    });
    const have = new Set((profile.measurements || []).map((x) => (typeof x === 'object' ? x.id : x)));
    if (Object.values(measId).some((id) => !have.has(id))) {
      profile = await s.patch(`/api/api/asset-profiles/${profile.id}/`, { measurements: [...new Set([...have, ...Object.values(measId)])] });
      log('  ~ profile measurements');
    }
    // 4. asset
    let asset = assets.get(d.tag);
    const body = { name: d.name, profile_id: profile.id, infrastructure_id: state.infrastructure, geo_ref: SITE };
    if (!asset) {
      const proto = m.protocol.modbus_tcp ? 'Modbus TCP' : 'SNMP v2c';
      asset = await s.post('/api/api/assets/', {
        ...body, asset_tag: d.tag, version: '1.0',
        description: `${ident.vendor_name} ${ident.model_name}, ${d.what}. ERSS command centre (DCAS HQ, Warsan). ${proto}, read by the site gateway.`,
        metadata: { source: 'ERSS virtual device lab', site: 'DCAS Headquarters, Warsan', catalogue_id: m.catalogue_id,
          protocol: proto, vendor: ident.vendor_name, model: ident.model_name, register_map: (m.sources ?? []).join('; ') },
      });
      log(`  + asset ${d.name}`);
    } else {
      await s.put(`/api/api/assets/${asset.id}/`, body);
    }
    if (state.tag) await s.patch(`/api/api/assets/${asset.id}/tags/`, { tag_ids: [state.tag], mode: 'append' }).catch(() => {});
    // 5. mappings
    const todo = keysOf(d).map((k) => ({ source_tag: `${SOURCE_TABLE}.${d.tag}.${k.key}`, asset: asset.id, measurement: measId[k.key], enabled: true, connector: conn.id }))
      .filter((x) => !mapped.has(x.source_tag));
    if (todo.length) { await s.post('/api/api/konnekt/mappings/bulk/', { mappings: todo }); log(`  + ${todo.length} mappings`); }
  }

  // 6. FEEDS relationships
  assets = await assetsNow();
  const feeds = (await s.all('/api/api/relationship-types/')).find((t) => t.code === 'FEEDS');
  for (const [from, to] of FEEDS) {
    const a = assets.get(from), b = assets.get(to);
    const rel = await s.get(`/api/api/assets/${a.id}/relationships/?page_size=100`);
    const exists = (rel.results ?? []).some((r) => r.relationship_type.code === 'FEEDS' && r.source_asset?.id === a.id && r.target_asset?.id === b.id);
    if (!exists) {
      await s.post('/api/api/entity-relationships/', { relationship_type_id: feeds.id, source_asset_id: a.id, target_asset_id: b.id,
        source_infrastructure_id: null, target_infrastructure_id: null });
      log(`  + ${from} FEEDS ${to}`);
    }
  }

  // 7. saved graph: the functional view, downstream from the generator
  const gen = assets.get('ERSS-CC-GEN-01');
  const config = { mode: 'entity', entityKind: 'asset', selectedEntity: { id: gen.id, label: gen.name }, direction: 'downstream',
    depth: 4, filterType: 'FEEDS', relationshipView: 'functional', newRelationshipsSince: null, extraEntities: [] };
  const views = await s.all('/api/api/saved-graph-views/');
  const view = views.find((v) => v.name === GRAPH);
  const vbody = { name: GRAPH, description: 'ERSS command centre: utility and standby generator → LT panel → comms UPS → 112 call gateway and TETRA base station.', config };
  if (view) await s.patch(`/api/api/saved-graph-views/${view.id}/`, vbody); else { await s.post('/api/api/saved-graph-views/', vbody); log(`  + saved graph ${GRAPH}`); }

  const run = await s.post(`/api/api/konnekt/connectors/${conn.id}/run-mapping/`, {}).catch((e) => ({ error: e.message.slice(0, 200) }));
  log('run-mapping:', JSON.stringify(run).slice(0, 200));
  log(`\nStudio: Asset Inventory → Relationship Mapping → Graphs → ${GRAPH}`);
}

main().catch((e) => { console.error(e.message); process.exit(1); });
