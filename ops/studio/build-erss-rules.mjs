// Builds ERSS's advisories in Studio's own rules engine (Measurement Monitor): use cases,
// insight and advisory templates, and rules on the ERSS zone and hospital assets. Studio
// evaluates them on its schedule against the readings it holds (load-erss-readings.mjs now,
// Konnekt once the adapter is live) and raises insights and advisories; ERSS reads them back
// (server/services/studioAdvisories.js) and files them in its advisory hub.
//
// The rules are the ERSS detectors that fit per-asset readings (docs/08 §4.1):
//   R-ERSS-RESP-001  Response breach        zone median response above target      predefined
//   R-ERSS-TGT-001   Within-target drop     zone share within target below 80 %    predefined
//   R-ERSS-ED-001    Hospital load          ED occupancy above 85 %                predefined
//   R-ERSS-DEM-001   Demand anomaly         ERSS's robust z-score on calls/hour    custom (Python)
// Equity, coverage gap and pre-empt shortfall need incident- and fleet-level data, so they
// run in the flows/erss/erss_advisories flow instead (build-erss-flows.mjs).
//
//   node ops/studio/build-erss-rules.mjs            create or update; use cases active
//   node ops/studio/build-erss-rules.mjs --nudge    also attach the External API Call that tells
//                                                   ERSS to fetch at once (ERSS_URL, ERSS_PUSH_KEY)
//   node ops/studio/build-erss-rules.mjs --run      evaluate every ERSS use case now
//   node ops/studio/build-erss-rules.mjs --pause    set the ERSS use cases inactive
//   node ops/studio/build-erss-rules.mjs --status   use cases, rules and the latest insights
//   node ops/studio/build-erss-rules.mjs --remove   take it all out again
//
// Idempotent; ids go to .studio-state.json under "rules".

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Studio } from './studio-client.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const STATE = path.join(HERE, '.studio-state.json');
const args = process.argv.slice(2);
const flag = (f) => args.includes(f);
const B = '/api/measurement-monitor';
const ERSS_URL = (process.env.ERSS_URL || 'https://erss-api.astrikos.xyz:8443').replace(/\/$/, '');

const state = JSON.parse(fs.readFileSync(STATE, 'utf8'));
const P = state.platform ?? {};
state.rules ||= {};
const save = () => fs.writeFileSync(STATE, JSON.stringify(state, null, 2));
const s = new Studio();
const log = (...m) => console.log(...m);
const rows = (x) => x?.results ?? x ?? [];

export const USECASES = {
  response: {
    usecase_name: 'ERSS · Response performance',
    description: 'ERSS (Dubai ambulance response): zones whose response times stay above target. Hourly readings per zone; looks at the last three days, every hour.',
    run_period_mins: 60, evaluation_window_mins: 3 * 24 * 60, cooldown_hours: 12,
  },
  hospital: {
    usecase_name: 'ERSS · Hospital load',
    description: 'ERSS (Dubai ambulance response): emergency departments close to capacity, so new transports can be steered elsewhere.',
    run_period_mins: 15, evaluation_window_mins: 120, cooldown_hours: 2,
  },
  demand: {
    usecase_name: 'ERSS · Demand anomaly',
    description: 'ERSS (Dubai ambulance response): zones whose calls per hour have moved far from their usual level, sustained over two hours (ERSS method ewma-robust-z-v1). Looks at the last 7 days, every hour.',
    run_period_mins: 60, evaluation_window_mins: 7 * 24 * 60, cooldown_hours: 6,
  },
};

const INSIGHTS = {
  response: { name: 'ERSS · Median response above target', template_text: 'Median response time was above {threshold} s in {count} of {total} hours ({pct}%) over the last three days.' },
  target: { name: 'ERSS · Within-target share low', template_text: 'Fewer than {threshold}% of calls were reached within target in {count} of {total} hours ({pct}%) over the last three days.' },
  hospital: { name: 'ERSS · ED occupancy high', template_text: 'Emergency-department occupancy was above {threshold}% in {count} of {total} readings.' },
  demand: { name: 'ERSS · Calls off their usual level', template_text: 'Calls per hour have been far from this zone’s usual level for the last two hours: {count} of {total} hours in the window were beyond the |z| > 3 limit.' },
};

const ADVISORIES = {
  response: {
    name: 'ERSS · Response breach', header: 'Response times in this zone are above target',
    recommendation: 'Review standby positions and dispatch patterns for this zone, and check whether its ambulances are being drawn into neighbouring zones. Route to the zone commander.',
    possible_cause_text: 'Too few ambulances on standby in or near the zone, long turnout, or units repeatedly pulled out of the zone for other calls.',
    impact_text: 'Patients in this zone wait longer than the 8-minute target for an ambulance.',
  },
  target: {
    name: 'ERSS · Within-target drop', header: 'Fewer calls in this zone are reached within target',
    recommendation: 'Check standby coverage for the zone at the hours flagged and whether demand there has risen; consider a standby post or a relocation during those hours.',
    possible_cause_text: 'Demand above what the zone’s standby cover can meet, or traffic on the main access routes.',
    impact_text: 'A falling share of patients is reached within the response-time target.',
  },
  hospital: {
    name: 'ERSS · Hospital load', header: 'Emergency department close to capacity',
    recommendation: 'Steer new non-critical transports to the next nearest suitable hospital, alert the DHA coordinator, and watch hand-over times at this ED.',
    possible_cause_text: 'A surge of arrivals, slow hand-overs or a bed shortage at the hospital.',
    impact_text: 'Ambulances wait at hand-over and are off the road for longer.',
  },
  demand: {
    name: 'ERSS · Demand anomaly', header: 'Calls in this zone are far from their usual level',
    recommendation: 'Review staffing and standby positions in this zone for the current shift. Route to the category owner.',
    possible_cause_text: 'An event, an incident cluster or a data problem in this zone.',
    impact_text: 'Standby cover planned for normal demand may not match what the zone is seeing now.',
  },
};

const RULES = [
  { key: 'response', usecase: 'response', rule_id: 'R-ERSS-RESP-001', parameter_name: 'Response breach — median above target',
    profile: 'zone', measurement: 'ERSS_ResponseP50Sec', severity: 'moderate', eval_mode: 'pct_threshold', operator: '>', threshold: 480, pct_threshold: 50, insight: 'response', advisory: 'response' },
  { key: 'target', usecase: 'response', rule_id: 'R-ERSS-TGT-001', parameter_name: 'Within-target share below 80 %',
    profile: 'zone', measurement: 'ERSS_WithinTargetPct', severity: 'moderate', eval_mode: 'pct_threshold', operator: '<', threshold: 80, pct_threshold: 50, insight: 'target', advisory: 'target' },
  { key: 'hospital', usecase: 'hospital', rule_id: 'R-ERSS-ED-001', parameter_name: 'ED occupancy above 85 %',
    profile: 'hospital', measurement: 'ERSS_EdOccupancyPct', severity: 'high', eval_mode: 'any', operator: '>', threshold: 85, pct_threshold: null, insight: 'hospital', advisory: 'hospital' },
  { key: 'demand', usecase: 'demand', rule_id: 'R-ERSS-DEM-001', parameter_name: 'Demand anomaly — calls per hour',
    profile: 'zone', measurement: 'ERSS_Calls', severity: 'high', eval_mode: 'any', operator: '>', threshold: 3, pct_threshold: null, insight: 'demand', advisory: 'demand',
    custom: 'erss_demand_anomaly_detect.py' },
];

async function upsert(listPath, match, createPath, body, patchPath) {
  const all = await s.all(listPath);
  const have = all.find(match);
  if (have) { await s.patch(patchPath(have), body); return [have, false]; }
  return [await s.post(createPath, body), true];
}

async function build() {
  await s.login();
  const ids = state.rules;

  log('Use cases');
  ids.usecases ||= {};
  for (const [k, u] of Object.entries(USECASES)) {
    const body = { ...u, is_active: !flag('--pause') };
    const [row, made] = await upsert(`${B}/usecases/`, (x) => x.usecase_name === u.usecase_name, `${B}/usecases/`, body, (x) => `${B}/usecases/${x.usecase_id}/`);
    ids.usecases[k] = row.usecase_id;
    log(`  ${made ? '+' : '~'} ${u.usecase_name} (#${row.usecase_id})`);
  }
  save();

  log('Templates');
  ids.insights ||= {}; ids.advisories ||= {};
  for (const [k, t] of Object.entries(INSIGHTS)) {
    const [row, made] = await upsert(`${B}/insight-templates/`, (x) => x.name === t.name, `${B}/insight-templates/`, t, (x) => `${B}/insight-templates/${x.id}/`);
    ids.insights[k] = row.id;
    log(`  ${made ? '+' : '~'} insight  ${t.name}`);
  }
  for (const [k, t] of Object.entries(ADVISORIES)) {
    const [row, made] = await upsert(`${B}/advisory-templates/`, (x) => x.name === t.name, `${B}/advisory-templates/`, t, (x) => `${B}/advisory-templates/${x.id}/`);
    ids.advisories[k] = row.id;
    log(`  ${made ? '+' : '~'} advisory ${t.name}`);
  }
  save();

  log('Rules');
  ids.rules ||= {};
  const nudge = flag('--nudge');
  if (nudge && !process.env.ERSS_PUSH_KEY) throw new Error('--nudge needs ERSS_PUSH_KEY');
  for (const r of RULES) {
    const body = {
      rule_id: r.rule_id, usecase: ids.usecases[r.usecase], parameter_name: r.parameter_name,
      asset_profile: P[`profile_${r.profile}`], measurement: P.measurements[r.measurement], assets: [],
      rule_category: 'custom', severity: r.severity, detection_mode: r.custom ? 'custom' : 'predefined',
      eval_mode: r.eval_mode, operator: r.operator, threshold: r.threshold, pct_threshold: r.pct_threshold, condition_tree: null,
      insight_template: ids.insights[r.insight], insight_template_override: '', advisory_template: ids.advisories[r.advisory],
      is_active: true, evaluation_scope: 'profile', anchor_asset: null, bucket_minutes: 60,
      severity_bands: null, band_metric: 'auto', min_duration_minutes: null, trend_min_days: null, trend_slope_pct: false,
      rca_flow: null, rca_advisory_pool: [],
      actions: nudge ? [{
        action_type: 'API_CALL', label: 'Send to ERSS', execution_mode: 'automatic', order: 0, is_active: true,
        config: {
          url: `${ERSS_URL}/api/studio/advisories/nudge`, method: 'POST', timeout: 15,
          payload: { source: 'astrikos-studio', rule_id: r.rule_id },
          auth_type: 'STATIC_TOKEN', access_token: process.env.ERSS_PUSH_KEY, token_header: 'X-Studio-Push-Key', token_prefix: '',
        },
      }] : [],
    };
    const all = await s.all(`${B}/rules/`);
    const have = all.find((x) => x.rule_id === r.rule_id);
    let rule;
    if (have) {
      // Keep actions as they are unless --nudge says what they should be.
      const { actions, ...rest } = body;
      rule = await s.patch(`${B}/rules/${have.id}/`, nudge ? body : rest);
      log(`  ~ ${r.rule_id} ${r.parameter_name}`);
    } else {
      rule = await s.post(`${B}/rules/`, body);
      log(`  + ${r.rule_id} ${r.parameter_name}`);
    }
    rule = await s.get(`${B}/rules/${rule.id ?? have.id}/`);
    ids.rules[r.key] = { id: rule.id, rule_id: r.rule_id, detector_flow: rule.detector_flow ?? null };
    save();

    // A custom rule: Studio generated its detector flow (fetch → detect → emit); put ERSS's
    // detection code into the detect step, and leave Studio's own fetch and emit steps alone.
    if (r.custom) {
      if (!rule.detector_flow) throw new Error(`${r.rule_id}: Studio made no detector flow`);
      const { nodes } = await s.get(`/api/api/flows/${rule.detector_flow}/nodes/`);
      const detect = nodes.find((n) => n.node_type === 'FunctionNode' && /custom_detect/.test(n.definition?.name ?? n.definition?.full_name ?? ''));
      if (!detect) throw new Error(`${r.rule_id}: no detect step in flow ${rule.detector_flow}`);
      const fd = new FormData();
      const code = fs.readFileSync(path.join(HERE, 'flows', r.custom), 'utf8');
      fd.append('code', new Blob([code], { type: 'text/plain' }), `${detect.definition.name}.py`);
      await s.req('PATCH', `/api/api/functions/${detect.definition.id}/`, fd);
      ids.rules[r.key].detect_function = detect.definition.id;
      save();
      const flow = await s.get(`/api/api/flows/${rule.detector_flow}/`);
      log(`    detect step ${detect.definition.full_name ?? detect.definition.name} ← flows/${r.custom}  (flow ${flow.full_name})`);
      const dag = await s.get(`/api/api/flows/${rule.detector_flow}/airflow/dag/current/`).catch(() => null);
      if (dag?.dag_id) { await s.patch(`/api/api/flows/${rule.detector_flow}/airflow/dag/current/`, { trigger_sync: true }); log('    schedule re-synced'); }
    }
  }
}

async function run() {
  await s.login();
  for (const [k, id] of Object.entries(state.rules.usecases ?? {})) {
    const r = await s.post(`${B}/usecases/${id}/evaluate-now/`, {});
    log(`${USECASES[k].usecase_name}: ${JSON.stringify(r).slice(0, 200)}`);
  }
}

async function status() {
  await s.login();
  for (const [k, id] of Object.entries(state.rules.usecases ?? {})) {
    const u = await s.get(`${B}/usecases/${id}/`);
    log(`\n${u.usecase_name}  ${u.is_active ? 'active' : 'paused'} · every ${u.run_period_mins} min · window ${u.evaluation_window_mins} min · last run ${u.last_evaluated_at ?? 'never'}`);
    for (const r of u.rules ?? []) log(`  ${r.rule_id} ${r.parameter_name} (${r.detection_mode}${r.detector_implemented ? ', implemented' : ''}) actions: ${(r.actions ?? []).map((a) => `${a.action_type}/${a.execution_mode}`).join(', ') || 'none'}`);
    const ins = await s.get(`${B}/usecases/${id}/insights/`);
    log(`  insights: ${ins.page?.count ?? rows(ins).length}`);
    for (const i of rows(ins).slice(0, 5)) log(`    ${i.timestamp} ${i.insight_id} ${i.entity_name} ${i.severity}: ${i.insight_text?.slice(0, 120)}`);
  }
}

async function remove() {
  await s.login();
  const ids = state.rules;
  for (const r of Object.values(ids.rules ?? {})) {
    await s.del(`${B}/rules/${r.id}/`).catch((e) => log('  rule', e.message.slice(0, 120)));
    if (r.detector_flow) await s.del(`/api/api/flows/${r.detector_flow}/`).catch(() => {});
  }
  for (const id of Object.values(ids.usecases ?? {})) await s.del(`${B}/usecases/${id}/`).catch((e) => log('  usecase', e.message.slice(0, 120)));
  for (const id of Object.values(ids.insights ?? {})) await s.del(`${B}/insight-templates/${id}/`).catch(() => {});
  for (const id of Object.values(ids.advisories ?? {})) await s.del(`${B}/advisory-templates/${id}/`).catch(() => {});
  state.rules = {}; save();
  log('ERSS rules, use cases and templates removed');
}

const main = flag('--status') ? status : flag('--remove') ? remove : flag('--run') ? run : build;
main().catch((e) => { console.error(e.message); process.exit(1); });
