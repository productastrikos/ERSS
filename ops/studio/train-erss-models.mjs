#!/usr/bin/env node
/**
 * Trains the ERSS models inside Astrikos Studio's ML engine (Execution flows, /api/v2/execution-flows),
 * on the CSVs from export-erss-sample.mjs. Studio stores the data, trains, keeps the models and
 * answers predictions; this script only drives its wizard the way the web UI does
 * (create → upload CSV → analyse → ML upload → train → save results), so every run is
 * visible and re-runnable from Studio's ML page.
 *
 *   node ops/studio/train-erss-models.mjs                 # train / retrain everything
 *   node ops/studio/train-erss-models.mjs --only demand   # one execution
 *   node ops/studio/train-erss-models.mjs --forecast      # just refresh the forecast and surge scores
 *
 * Writes ops/studio/data/ml-results.json: metrics per model, the next 14 days of demand and the
 * last week's surge hours (Studio's predictions), which push-erss-to-studio.mjs publishes to Viz.
 * Execution ids go to .studio-state.json → platform.ml.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Studio } from './studio-client.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.join(HERE, 'data');
const STATE = path.join(HERE, '.studio-state.json');
const RESULTS = path.join(DATA, 'ml-results.json');
const B = '/api/v2/execution-flows/';
const args = process.argv.slice(2);
const only = args.includes('--only') ? args[args.indexOf('--only') + 1] : null;

/** Incident features: what is known at dispatch, as export-erss-sample.mjs encodes it (all numeric). */
const incidentFeatures = () => fs.readFileSync(path.join(DATA, 'incident-response.csv'), 'utf8').split('\n', 1)[0].trim().split(',')
  .filter((c) => /^(priority_level|hour|weekday|route_eta_sec|kind_|zone_|unit_)/.test(c) && c !== 'zone_ref' && c !== 'zone_class' && c !== 'unit_kind').join(',');

/** The ERSS executions and the models each trains (Studio's ml-train body, minus file_path). */
export const EXECUTIONS = {
  // Studio's predictor steps in days from the end of the training split, so the forecast is daily.
  demand: {
    name: 'ERSS · Zone demand forecast',
    description: 'Daily emergency-call demand across the ERSS response zones (Dubai), from 90 days of ERSS history. '
      + 'Prophet (weekly seasonality) forecasts the next 14 days for rostering and ambulance pre-positioning.',
    csv: 'city-demand-daily.csv',
    models: [
      { key: 'forecast', task_type: 'forecasting', model_type: 'Prophet', date_column: 'date', target_column: 'calls', test_size: 10 },
    ],
  },
  surge: {
    name: 'ERSS · Demand surge detection',
    description: 'Hourly emergency-call demand across the ERSS response zones. Isolation Forest learns the normal '
      + 'calls / P1 calls pattern for each hour and weekday and flags the hours that break it (surges, incidents with many callers).',
    csv: 'city-demand-hourly.csv',
    models: [
      { key: 'surge', task_type: 'anomaly_detection', model_type: 'Isolation Forest', feature_columns: 'calls,p1_calls,hour,weekday' },
    ],
  },
  response: {
    name: 'ERSS · Response time & target breach',
    description: 'One row per ERSS incident (90 days): what is known at dispatch → call-to-scene response time (regression) '
      + 'and whether the priority target is met (classification).',
    csv: 'incident-response.csv',
    models: [
      { key: 'response_time', task_type: 'regression', model_type: 'XGBoost', target_column: 'response_sec', feature_columns: incidentFeatures, test_size: 20 },
      { key: 'target_breach', task_type: 'classification', model_type: 'XGBoost', target_column: 'within_target', feature_columns: incidentFeatures, test_size: 20 },
    ],
  },
};

const s = new Studio();
const state = fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE, 'utf8')) : {};
state.platform ||= {}; state.platform.ml ||= {};
const save = () => fs.writeFileSync(STATE, JSON.stringify(state, null, 2));
const results = fs.existsSync(RESULTS) ? JSON.parse(fs.readFileSync(RESULTS, 'utf8')) : { models: {} };
const saveResults = () => fs.writeFileSync(RESULTS, JSON.stringify(results, null, 2));

async function execution(slot, spec) {
  const all = await s.all(B);
  let ex = all.find((e) => e.id === state.platform.ml[slot]) || all.find((e) => e.name === spec.name);
  if (!ex) { ex = await s.post(B, { name: spec.name, description: spec.description, model_type: 'Advanced Pattern Recognition', batch_monitor: false }); console.log(`  + execution ${spec.name}`); }
  state.platform.ml[slot] = ex.id; save();
  return ex;
}

async function train(slot, spec) {
  console.log(`\n${spec.name}`);
  const ex = await execution(slot, spec);
  const file = path.join(DATA, spec.csv);
  if (!fs.existsSync(file)) throw new Error(`${file} missing: run export-erss-sample.mjs first`);
  const fd = new FormData();
  fd.append('file', new Blob([fs.readFileSync(file)], { type: 'text/csv' }), `erss-${spec.csv}`);
  await s.post(`${B}${ex.id}/upload-csv/`, fd);
  const an = await s.post(`${B}${ex.id}/analyze-data/`);
  console.log(`  data: ${an.analysis_results?.row_count} rows × ${an.analysis_results?.column_count} columns`);
  const up = await s.post(`${B}${ex.id}/ml-upload-csv/`);

  const trained = {};
  for (const m of spec.models) {
    const { key, ...body } = m;
    const t0 = Date.now();
    if (typeof body.feature_columns === 'function') body.feature_columns = body.feature_columns();
    const r = await s.post(`${B}${ex.id}/ml-train/`, { ...body, file_path: up.file_path });
    if (!r.success) throw new Error(`${key}: ${JSON.stringify(r).slice(0, 300)}`);
    trained[`${m.task_type}_${m.model_type}`] = r;
    results.models[key] = {
      execution: spec.name, task_type: m.task_type, model_type: m.model_type, model_file: path.basename(r.model_path || ''),
      metrics: r.metrics, target: m.target_column ?? null, trained_at: new Date().toISOString(),
    };
    console.log(`  ${key}: ${m.model_type} in ${((Date.now() - t0) / 1000).toFixed(1)} s`, JSON.stringify(r.metrics));
  }
  // What the wizard saves after training, so the run shows on Studio's execution page.
  const last = spec.models.at(-1);
  await s.patch(`${B}${ex.id}/`, { training_results: trained, training_config: { ...(ex.training_config || {}), ml_training: { task_type: last.task_type, model_type: last.model_type } } });
  saveResults();
}

/**
 * The next `days` days of demand from Studio's forecast model. Its predictor starts after the
 * training split, so ask for the test days too and keep the ones after the last actual day.
 */
async function forecast(days = 14) {
  const m = results.models.forecast;
  if (!m?.model_file) throw new Error('No forecast model yet: train first');
  const rows = fs.readFileSync(path.join(DATA, EXECUTIONS.demand.csv), 'utf8').trim().split('\n').slice(1).map((l) => l.split(','));
  const lastDay = rows.at(-1)[0];
  const testDays = Math.ceil(rows.length * EXECUTIONS.demand.models[0].test_size / 100);
  const fd = new FormData(); fd.append('model_filename', m.model_file); fd.append('periods', String(testDays + days + 2));
  const r = await s.post(`${B}ml-predict/`, fd);
  const pts = (r.predictions || []).map((v, i) => ({ date: String(r.dates?.[i]).slice(0, 10), calls: Math.max(0, Math.round(v)) }))
    .filter((p) => p.date > lastDay).slice(0, days);
  results.forecast = { model_file: m.model_file, generated_at: new Date().toISOString(), after: lastDay, days, points: pts };
  // The actuals the forecast continues from, for the chart.
  results.actual_daily = rows.slice(-28).map((r) => ({ date: r[0], calls: Number(r[3]) }));
  saveResults();
  console.log(`\nForecast: ${pts.length} days after ${lastDay}: ${pts.map((p) => p.calls).join(' ')}`);
}

/** Scores the last week's hours with Studio's surge model: which hours broke the normal pattern. */
async function scoreSurge(hours = 168) {
  const m = results.models.surge;
  if (!m?.model_file) throw new Error('No surge model yet: train first');
  const lines = fs.readFileSync(path.join(DATA, EXECUTIONS.surge.csv), 'utf8').trim().split('\n');
  const head = lines[0].split(',');
  const recent = lines.slice(-hours);
  const fd = new FormData();
  fd.append('model_filename', m.model_file);
  fd.append('file', new Blob([[lines[0], ...recent].join('\n') + '\n'], { type: 'text/csv' }), 'erss-last-week.csv');
  const r = await s.post(`${B}ml-predict/`, fd);
  // The model flags hours that are unusual either way; say which way against that hour's norm.
  const parse = (l) => Object.fromEntries(l.split(',').map((x, j) => [head[j], x]));
  const norm = Array(24).fill(0).map(() => [0, 0]);
  for (const l of lines.slice(1)) { const v = parse(l); norm[+v.hour][0] += +v.calls; norm[+v.hour][1] += 1; }
  const rows = recent.map((l, i) => {
    const v = parse(l); const typical = norm[+v.hour][0] / norm[+v.hour][1];
    const unusual = r.predictions[i] === -1;
    return { ts: v.ts, calls: Number(v.calls), p1_calls: Number(v.p1_calls), typical: Math.round(typical * 10) / 10,
      unusual, kind: !unusual ? null : Number(v.calls) >= typical ? 'surge' : 'lull', score: Math.round(r.scores[i] * 1000) / 1000 };
  });
  const surges = rows.filter((x) => x.kind === 'surge').length;
  results.surge = { model_file: m.model_file, generated_at: new Date().toISOString(), hours, unusual: rows.filter((x) => x.unusual).length, surges, rows };
  saveResults();
  console.log(`Surge: ${results.surge.unusual} of ${hours} hours unusual, ${surges} of them surges`);
}

await s.login();
if (!args.includes('--forecast')) for (const [slot, spec] of Object.entries(EXECUTIONS)) if (!only || only === slot) await train(slot, spec);
if (!only || only === 'demand') await forecast();
if (!only || only === 'surge') await scoreSurge();
console.log(`\nResults → ${path.relative(process.cwd(), RESULTS)}`);
