// Studio's rules for the command centre circuit (Measurement Monitor), like build-ups-rules.mjs.
// Use case "ERSS · Command centre power and comms"; every rule's advisory comes back to the ERSS
// advisory hub through the bridge (rule ids mapped in server/services/advisories.js).
//
//   R-ERSS-CC-MAINS-001    utility lost, command centre on generator     generator mains L1-N < 150 V
//   R-ERSS-CC-GEN-001      generator shutdown alarm (fail to start …)     generator status flags >= 4096 (bit 12)
//   R-ERSS-CC-UPSBATT-001  comms UPS on battery                           UPS input status != 0
//   R-ERSS-CC-UPSLOW-001   comms UPS under 10 minutes of battery          UPS runtime < 600 s
//   R-ERSS-CC-UPSOFF-001   comms UPS output off: 112 and radio down       UPS output voltage < 100 V
//   R-ERSS-CC-112-001      112 E1 trunk out of service                    trunks in service < 4
//   R-ERSS-CC-RADIO-001    radio site in local fallback                   site mode > 1.5
//
//   node ops/virtual-devices/studio/build-cc-rules.mjs            create or update
//   node ops/virtual-devices/studio/build-cc-rules.mjs --run      evaluate now
//   node ops/virtual-devices/studio/build-cc-rules.mjs --status   rules, open events, latest insights

import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Studio } from '../../studio/studio-client.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const B = '/api/measurement-monitor';
const ERSS_URL = (process.env.ERSS_URL || 'https://erss-api.astrikos.xyz:8443').replace(/\/$/, '');
const flag = (f) => process.argv.includes(f);
const log = (...m) => console.log(...m);
const rows = (x) => x?.results ?? x ?? [];

const USECASE = {
  usecase_name: 'ERSS · Command centre power and comms',
  description: 'ERSS (Dubai ambulance response): the command centre\'s power chain and the communications it carries. Utility and standby generator feed the LT panel, which feeds the comms UPS, which carries the 112 call gateway and the TETRA base station. Every 5 minutes over the last 10.',
  run_period_mins: 5, evaluation_window_mins: 10, cooldown_hours: 1,
};
const DOWNSTREAM = 'LT panel → comms UPS → 112 call gateway and TETRA base station';

const R = [
  { k: 'mains', rule_id: 'R-ERSS-CC-MAINS-001', profile: 'ERSS CC Generator (DSE7320 AMF)', measurement: 'ERSS_GEN_mains_l1n_v', operator: '<', threshold: 150, severity: 'high',
    parameter_name: 'Command centre utility supply lost',
    insight: 'The generator controller measured the utility (mains) supply below {threshold} V in {count} of {total} readings ({pct}%) over the last 10 minutes.',
    advisory: { header: 'Command centre lost utility power',
      recommendation: 'Report the outage to DEWA, confirm the standby generator has started and is carrying the load, check its fuel level, and keep the facilities team on standby until utility power is back.',
      possible_cause_text: 'Utility (DEWA) outage or a fault on the incoming supply.',
      impact_text: `Everything downstream of the generator depends on it now: ${DOWNSTREAM}.` } },
  { k: 'gen', rule_id: 'R-ERSS-CC-GEN-001', profile: 'ERSS CC Generator (DSE7320 AMF)', measurement: 'ERSS_GEN_status_flags', operator: '>', threshold: 4095, severity: 'critical',
    parameter_name: 'Command centre generator shutdown alarm',
    insight: 'The generator controller reported a shutdown alarm (fail to start, high coolant temperature or low fuel) in {count} of {total} readings ({pct}%) over the last 10 minutes.',
    advisory: { header: 'Command centre standby generator failed',
      recommendation: 'Send the facilities team to the generator now. If utility power is also off, the communications equipment is on UPS battery only: prepare to move 112 call handling and radio dispatch to the backup centre.',
      possible_cause_text: 'Generator failed to start, or shut down on high coolant temperature or low fuel.',
      impact_text: `No backup supply for ${DOWNSTREAM}; on a utility outage the UPS battery is all that is left (about 20 minutes).` } },
  // Early warnings: the generator is still running, but heading for a shutdown.
  { k: 'gentemp', rule_id: 'R-ERSS-CC-GENTEMP-001', profile: 'ERSS CC Generator (DSE7320 AMF)', measurement: 'ERSS_GEN_coolant_temp_c', operator: '>', threshold: 90, severity: 'high',
    parameter_name: 'Command centre generator overheating',
    insight: 'The generator coolant was above {threshold} °C in {count} of {total} readings ({pct}%) over the last 10 minutes. It normally runs at 84 °C; the controller warns at 92 °C and shuts the engine down at 98 °C.',
    advisory: { header: 'Command centre generator overheating: shutdown expected',
      recommendation: 'Send the facilities team to the generator now to check the radiator, fan belt and coolant level, and shed non-essential load on the LT panel. If the engine shuts down while utility power is off, the comms UPS lasts about 20 minutes: get the backup centre ready to take 112 calls and radio dispatch.',
      possible_cause_text: 'Cooling fault: radiator blocked, fan belt slipping or coolant low.',
      impact_text: `If the engine shuts down during a utility outage, ${DOWNSTREAM} run on UPS battery only.` } },
  { k: 'genfuel', rule_id: 'R-ERSS-CC-GENFUEL-001', profile: 'ERSS CC Generator (DSE7320 AMF)', measurement: 'ERSS_GEN_fuel_level_pct', operator: '<', threshold: 20, severity: 'high',
    parameter_name: 'Command centre generator fuel low',
    insight: 'The generator fuel level was below {threshold}% in {count} of {total} readings ({pct}%) over the last 10 minutes. The controller shuts the engine down when the tank runs dry.',
    advisory: { header: 'Command centre generator fuel low: refuel before it runs dry',
      recommendation: 'Order an emergency fuel delivery now and confirm the arrival time. At full load the engine burns about 60 litres an hour; keep the facilities team at the generator until it is refuelled.',
      possible_cause_text: 'Long generator run during a utility outage, a missed refuelling, or a fuel leak.',
      impact_text: `When the tank runs dry the engine stops, and ${DOWNSTREAM} fall back to UPS battery.` } },
  { k: 'upsbatt', rule_id: 'R-ERSS-CC-UPSBATT-001', profile: 'ERSS CC Comms UPS (APC SRT10K)', measurement: 'ERSS_CCUPS_input_status_bf', operator: '>', threshold: 0.5, severity: 'high',
    parameter_name: 'Command centre comms UPS on battery',
    insight: 'The comms UPS reported its input out of range (running on battery) in {count} of {total} readings ({pct}%) over the last 10 minutes.',
    advisory: { header: 'Command centre comms UPS on battery',
      recommendation: 'Check why the LT panel is not supplying the UPS (utility and generator). Prepare the backup centre for 112 call handling and radio dispatch.',
      possible_cause_text: 'Utility lost and the generator not on load, or a fault on the UPS feeder.',
      impact_text: 'The 112 call gateway and the TETRA base station run on battery: about 20 minutes at normal load.' } },
  { k: 'upslow', rule_id: 'R-ERSS-CC-UPSLOW-001', profile: 'ERSS CC Comms UPS (APC SRT10K)', measurement: 'ERSS_CCUPS_battery_runtime_s', operator: '<', threshold: 600, severity: 'critical',
    parameter_name: 'Command centre comms UPS under 10 minutes',
    insight: 'The comms UPS reported less than 10 minutes of battery runtime in {count} of {total} readings ({pct}%) over the last 10 minutes.',
    advisory: { header: '112 and radio have under 10 minutes of power',
      recommendation: 'Move 112 call handling and radio dispatch to the backup centre now; tell crews to use mobile data for dispatch.',
      possible_cause_text: 'Comms UPS on battery with no utility or generator supply.',
      impact_text: 'When the battery is flat the 112 call gateway and the TETRA base station go off: no incoming 112 calls, no radio from this site.' } },
  { k: 'upsoff', rule_id: 'R-ERSS-CC-UPSOFF-001', profile: 'ERSS CC Comms UPS (APC SRT10K)', measurement: 'ERSS_CCUPS_output_voltage_v', operator: '<', threshold: 100, severity: 'critical',
    parameter_name: 'Command centre comms UPS output off',
    insight: 'The comms UPS reported no output voltage in {count} of {total} readings ({pct}%) over the last 10 minutes.',
    advisory: { header: 'Command centre 112 gateway and radio site without power',
      recommendation: 'Run 112 call handling and radio dispatch from the backup centre and dispatch by mobile data until power is restored at the command centre.',
      possible_cause_text: 'Comms UPS battery exhausted with no utility or generator supply.',
      impact_text: 'The 112 call gateway and the TETRA base station are off: 112 calls fail over to the operator\'s backup routing, crews near the command centre lose this radio site.' } },
  { k: 'trunk', rule_id: 'R-ERSS-CC-112-001', profile: 'ERSS CC 112 Gateway (Mediant 1000)', measurement: 'ERSS_SBC_trunks_up', operator: '<', threshold: 3.5, severity: 'high',
    parameter_name: '112 E1 trunk out of service',
    insight: 'The 112 call gateway reported fewer than 4 E1 trunks in service in {count} of {total} readings ({pct}%) over the last 10 minutes.',
    advisory: { header: '112 trunk down: calls may overflow',
      recommendation: 'Raise a fault with the operator for the trunk that is down, and watch for rejected calls at peak; ask the operator to reroute 112 to the remaining trunks.',
      possible_cause_text: 'E1 loss of signal on an operator trunk.',
      impact_text: 'Fewer channels for incoming 112 calls: at peak demand, calls find no free channel.' } },
  { k: 'radio', rule_id: 'R-ERSS-CC-RADIO-001', profile: 'ERSS CC TETRA Base Station', measurement: 'ERSS_TBS_site_mode', operator: '>', threshold: 1.5, severity: 'high',
    parameter_name: 'Radio site in local fallback',
    insight: 'The TETRA base station reported local site trunking (site link to the switch lost) in {count} of {total} readings ({pct}%) over the last 10 minutes.',
    advisory: { header: 'Radio site degraded: dispatch cannot reach crews on this site',
      recommendation: 'Fall back to mobile data for dispatch to crews in this site\'s area, and raise a fault on the site link.',
      possible_cause_text: 'Site link from the base station to the TETRA switch is down.',
      impact_text: 'Crews on this site can talk to each other but not to dispatch.' } },
];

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

async function upsert(path, match, body, idOf) {
  const have = (await s.all(path)).find(match);
  if (have) { await s.patch(`${path}${idOf(have)}/`, body); return [have, false]; }
  return [await s.post(path, body), true];
}
const findUsecase = async () => (await s.all(`${B}/usecases/`)).find((u) => u.usecase_name === USECASE.usecase_name);

async function build() {
  const profiles = new Map((await s.all('/api/api/asset-profiles/')).map((p) => [p.name, p.id]));
  const meas = new Map((await s.all('/api/api/measurement-profiles/')).map((m) => [m.key, m.id]));
  const [uc, ucMade] = await upsert(`${B}/usecases/`, (x) => x.usecase_name === USECASE.usecase_name, { ...USECASE, is_active: true }, (x) => x.usecase_id);
  log(`${ucMade ? '+' : '~'} use case ${USECASE.usecase_name} (#${uc.usecase_id})`);
  const pushKey = process.env.ERSS_PUSH_KEY || env.STUDIO_PUSH_KEY;
  for (const r of R) {
    if (!profiles.get(r.profile) || !meas.get(r.measurement)) throw new Error(`${r.rule_id}: run build-cc-circuit.mjs first (${r.profile} / ${r.measurement})`);
    const [ins] = await upsert(`${B}/insight-templates/`, (x) => x.name === `ERSS · ${r.parameter_name}`,
      { name: `ERSS · ${r.parameter_name}`, template_text: r.insight }, (x) => x.id);
    const [adv] = await upsert(`${B}/advisory-templates/`, (x) => x.name === `ERSS · ${r.advisory.header}`,
      { name: `ERSS · ${r.advisory.header}`, ...r.advisory }, (x) => x.id);
    const body = {
      rule_id: r.rule_id, usecase: uc.usecase_id, parameter_name: r.parameter_name,
      asset_profile: profiles.get(r.profile), measurement: meas.get(r.measurement), assets: [],
      rule_category: 'custom', severity: r.severity, detection_mode: 'predefined',
      eval_mode: 'any', operator: r.operator, threshold: r.threshold, pct_threshold: null, condition_tree: null,
      insight_template: ins.id, insight_template_override: '', advisory_template: adv.id,
      is_active: true, evaluation_scope: 'profile', anchor_asset: null, bucket_minutes: 5,
      severity_bands: null, band_metric: 'auto', min_duration_minutes: null, trend_min_days: null, trend_slope_pct: false,
      rca_flow: null, rca_advisory_pool: [],
      actions: pushKey ? [{
        action_type: 'API_CALL', label: 'Send to ERSS', execution_mode: 'automatic', order: 0, is_active: true,
        config: {
          url: `${ERSS_URL}/api/studio/advisories/nudge`, method: 'POST', timeout: 15,
          payload: { source: 'astrikos-studio', rule_id: r.rule_id },
          auth_type: 'STATIC_TOKEN', access_token: pushKey, token_header: 'X-Studio-Push-Key', token_prefix: '',
        },
      }] : [],
    };
    const [, made] = await upsert(`${B}/rules/`, (x) => x.rule_id === r.rule_id, body, (x) => x.id);
    log(`${made ? '+' : '~'} ${r.rule_id} ${r.parameter_name}${pushKey ? ' (Send to ERSS)' : ''}`);
  }
}

async function run() {
  const uc = await findUsecase();
  log(JSON.stringify(await s.post(`${B}/usecases/${uc.usecase_id}/evaluate-now/`, {})).slice(0, 600));
}

async function status() {
  const uc = await findUsecase();
  if (!uc) return log('no use case yet');
  const u = await s.get(`${B}/usecases/${uc.usecase_id}/`);
  log(`${u.usecase_name}  ${u.is_active ? 'active' : 'paused'} · every ${u.run_period_mins} min · last run ${u.last_evaluated_at ?? 'never'}`);
  for (const r of u.rules ?? []) log(`  ${r.rule_id} ${r.parameter_name} ${r.is_active ? '' : '(inactive)'}`);
  const ev = (await s.all(`${B}/events/?usecase=${uc.usecase_id}`)).filter((e) => e.usecase === uc.usecase_id);
  log(`  events: ${ev.length}`);
  for (const e of ev.slice(0, 10)) log(`    ${e.status} ${e.rule_id} ${e.asset?.name} first ${e.first_seen_at} last ${e.last_seen_at} value ${e.last_value}`);
  const ins = await s.get(`${B}/usecases/${uc.usecase_id}/insights/`);
  for (const i of rows(ins).slice(0, 5)) log(`  insight ${i.timestamp} ${i.insight_id} ${i.entity_name}: ${i.insight_text?.slice(0, 140)}`);
}

await (flag('--run') ? run() : flag('--status') ? status() : build());
