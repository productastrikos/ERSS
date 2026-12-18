// Studio's rules for the station UPS (Measurement Monitor), the same way build-erss-rules.mjs builds
// the zone and hospital rules. Use case "ERSS · Station power" (the bridge pulls every "ERSS · " use
// case into the ERSS advisory hub), with three rules on the "ERSS DC UPS" profile:
//   R-ERSS-UPS-BATT-001  on battery            ups_status  > 0.5   (1 on battery, 2 low, 3 output off)
//   R-ERSS-UPS-LOW-001   battery nearly flat   ups_status  > 1.5   (low battery or output off)
//   R-ERSS-UPS-TEMP-001  cabinet too hot       temperature > 45 °C
// Also names the asset "DSO Station DC UPS (ERSS-UPS-01)": ERSS reads the reference in brackets.
//
//   node ops/virtual-devices/studio/build-ups-rules.mjs           create or update
//   node ops/virtual-devices/studio/build-ups-rules.mjs --run     evaluate now
//   node ops/virtual-devices/studio/build-ups-rules.mjs --status  rules, open events, latest insights
//
// "Send to ERSS" (ERSS fetches at once) is attached when server/.env has STUDIO_PUSH_KEY.

import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Studio } from '../../studio/studio-client.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const B = '/api/measurement-monitor';
const ERSS_URL = (process.env.ERSS_URL || 'https://erss-api.astrikos.xyz:8443').replace(/\/$/, '');
const ASSET_TAG = 'ERSS-UPS-01';
const ASSET_NAME = 'DSO Station DC UPS (ERSS-UPS-01)';
const flag = (f) => process.argv.includes(f);
const log = (...m) => console.log(...m);
const rows = (x) => x?.results ?? x ?? [];

const USECASE = {
  usecase_name: 'ERSS · Station power',
  description: 'ERSS (Dubai ambulance response): power at the ambulance stations. The station UPS carries radio, network and dispatch equipment; on battery it has minutes, not hours. Every 5 minutes over the last 15.',
  run_period_mins: 5, evaluation_window_mins: 15, cooldown_hours: 1,
};

const INSIGHTS = {
  batt: { name: 'ERSS · Station UPS on battery', template_text: 'The station UPS reported running on battery in {count} of {total} readings ({pct}%) over the last 15 minutes: the utility supply has failed or sagged.' },
  low: { name: 'ERSS · Station UPS battery nearly flat', template_text: 'The station UPS reported low battery or output off in {count} of {total} readings ({pct}%) over the last 15 minutes.' },
  temp: { name: 'ERSS · Station UPS cabinet hot', template_text: 'The UPS cabinet temperature was above {threshold} °C in {count} of {total} readings ({pct}%) over the last 15 minutes.' },
};

const ADVISORIES = {
  batt: {
    name: 'ERSS · Station on UPS battery', header: 'Ambulance station running on UPS battery',
    recommendation: 'Confirm the utility outage with the station, start the standby generator, and prepare to move the station\'s radio and dispatch traffic to the neighbouring station if the supply is not back before the battery runs low.',
    possible_cause_text: 'Utility outage or brownout at the station; transfer to the generator has not happened.',
    impact_text: 'Station radio, network and dispatch equipment depend on the remaining battery runtime (about 20 minutes at normal load).',
  },
  low: {
    name: 'ERSS · Station UPS battery critical', header: 'Station UPS battery nearly flat',
    recommendation: 'Move the station\'s radio and dispatch traffic to the neighbouring station now and send the facilities team; the station loses its equipment when the battery is flat.',
    possible_cause_text: 'Utility supply still off and no generator on line.',
    impact_text: 'The ambulance station loses radio, network and dispatch equipment within minutes.',
  },
  temp: {
    name: 'ERSS · Station UPS overheating', header: 'Station UPS cabinet overheating',
    recommendation: 'Send the facilities team to check the UPS cabinet fan and room cooling; reduce non-essential load on the UPS until it is fixed.',
    possible_cause_text: 'Cabinet fan failure or room cooling failure.',
    impact_text: 'An overheating UPS shortens battery life and may shut down to protect itself.',
  },
};

const RULES = [
  { key: 'batt', rule_id: 'R-ERSS-UPS-BATT-001', parameter_name: 'Station UPS on battery', measurement: 'ERSS_UPS_ups_status', operator: '>', threshold: 0.5, severity: 'high' },
  { key: 'low', rule_id: 'R-ERSS-UPS-LOW-001', parameter_name: 'Station UPS battery nearly flat', measurement: 'ERSS_UPS_ups_status', operator: '>', threshold: 1.5, severity: 'critical' },
  { key: 'temp', rule_id: 'R-ERSS-UPS-TEMP-001', parameter_name: 'Station UPS cabinet above 45 °C', measurement: 'ERSS_UPS_temperature_c', operator: '>', threshold: 45, severity: 'moderate' },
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

async function findUsecase() {
  return (await s.all(`${B}/usecases/`)).find((u) => u.usecase_name === USECASE.usecase_name);
}

async function build() {
  // The asset's name carries its reference in brackets, as the ERSS assets do.
  const asset = (await s.all('/api/api/assets/')).find((a) => a.asset_tag === ASSET_TAG);
  if (!asset) throw new Error(`No asset ${ASSET_TAG}: run build-ups-asset.mjs first`);
  if (asset.name !== ASSET_NAME) { await s.patch(`/api/api/assets/${asset.id}/`, { name: ASSET_NAME }); log(`~ asset renamed "${ASSET_NAME}"`); }

  const profile = (await s.all('/api/api/asset-profiles/')).find((p) => p.name === 'ERSS DC UPS');
  const meas = new Map((await s.all('/api/api/measurement-profiles/')).map((m) => [m.key, m.id]));

  const [uc, ucMade] = await upsert(`${B}/usecases/`, (x) => x.usecase_name === USECASE.usecase_name, { ...USECASE, is_active: true }, (x) => x.usecase_id);
  log(`${ucMade ? '+' : '~'} use case ${USECASE.usecase_name} (#${uc.usecase_id})`);
  const ins = {}, adv = {};
  for (const [k, t] of Object.entries(INSIGHTS)) {
    const [row, made] = await upsert(`${B}/insight-templates/`, (x) => x.name === t.name, t, (x) => x.id);
    ins[k] = row.id; log(`${made ? '+' : '~'} insight  ${t.name}`);
  }
  for (const [k, t] of Object.entries(ADVISORIES)) {
    const [row, made] = await upsert(`${B}/advisory-templates/`, (x) => x.name === t.name, t, (x) => x.id);
    adv[k] = row.id; log(`${made ? '+' : '~'} advisory ${t.name}`);
  }

  const pushKey = process.env.ERSS_PUSH_KEY || env.STUDIO_PUSH_KEY;
  for (const r of RULES) {
    const body = {
      rule_id: r.rule_id, usecase: uc.usecase_id, parameter_name: r.parameter_name,
      asset_profile: profile.id, measurement: meas.get(r.measurement), assets: [],
      rule_category: 'custom', severity: r.severity, detection_mode: 'predefined',
      eval_mode: 'any', operator: r.operator, threshold: r.threshold, pct_threshold: null, condition_tree: null,
      insight_template: ins[r.key], insight_template_override: '', advisory_template: adv[r.key],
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
  log(JSON.stringify(await s.post(`${B}/usecases/${uc.usecase_id}/evaluate-now/`, {})).slice(0, 400));
}

async function status() {
  const uc = await findUsecase();
  if (!uc) return log('no use case yet');
  const u = await s.get(`${B}/usecases/${uc.usecase_id}/`);
  log(`${u.usecase_name}  ${u.is_active ? 'active' : 'paused'} · every ${u.run_period_mins} min · last run ${u.last_evaluated_at ?? 'never'}`);
  for (const r of u.rules ?? []) log(`  ${r.rule_id} ${r.parameter_name} ${r.is_active ? '' : '(inactive)'}`);
  const ev = (await s.all(`${B}/events/?usecase=${uc.usecase_id}`)).filter((e) => e.usecase === uc.usecase_id);
  log(`  events: ${ev.length}`);
  for (const e of ev.slice(0, 8)) log(`    ${e.status} ${e.rule_id} ${e.asset?.name} first ${e.first_seen_at} last ${e.last_seen_at} value ${e.last_value}`);
  const ins = await s.get(`${B}/usecases/${uc.usecase_id}/insights/`);
  for (const i of rows(ins).slice(0, 5)) log(`  insight ${i.timestamp} ${i.insight_id} ${i.entity_name}: ${i.insight_text?.slice(0, 140)}`);
}

await (flag('--run') ? run() : flag('--status') ? status() : build());
