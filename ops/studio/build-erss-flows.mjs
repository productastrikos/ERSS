// Builds the ERSS analytics flows in Astrikos Studio: each engine in ops/studio/flows/*.py becomes
// a Studio function (functions/erss/<name>) and a flow that runs it on a schedule
// (flows/erss/<name>, an Airflow DAG). Each run reads ERSS's data from the /api/studio adapter
// with the read key, computes, and posts its results to ERSS with the push key
// (server/services/studioBridge.js). ERSS shows Studio's results while they are fresh and falls
// back to its own engines when they are not (server/services/analyticsSource.js).
//
//   node ops/studio/build-erss-flows.mjs              create or update the functions and flows (no schedule)
//   node ops/studio/build-erss-flows.mjs --keys       also store the ERSS address and keys in each flow
//                                                     (ERSS_URL, ERSS_STUDIO_KEY, ERSS_PUSH_KEY, and for
//                                                     the page flows ERSS_DB_DSN: the read-only account,
//                                                     ops/studio/sql/studio-reader.sql)
//   node ops/studio/build-erss-flows.mjs --only erss_overview   build one flow
//   node ops/studio/build-erss-flows.mjs --schedule   also turn the schedules on: once the adapter is live
//   node ops/studio/build-erss-flows.mjs --run erss_live_kpis   run one flow now
//   node ops/studio/build-erss-flows.mjs --status     each flow's schedule, state and last runs
//   node ops/studio/build-erss-flows.mjs --remove     take the flows and functions out again
//
// Idempotent. Ids go to .studio-state.json under "flows".

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Studio } from './studio-client.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const STATE = path.join(HERE, '.studio-state.json');
const args = process.argv.slice(2);
const flag = (f) => args.includes(f);
const arg = (f) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : null; };

const ERSS_URL = (process.env.ERSS_URL || 'https://erss-api.astrikos.xyz:8443').replace(/\/$/, '');

/** The engines. `schedule` is cron, in UTC. Inputs are the same for all of them. */
export const FLOWS = [
  {
    name: 'erss_live_kpis', file: 'erss_live_kpis.py', schedule: '* * * * *',
    title: 'ERSS · Live KPIs',
    description: 'ERSS · Live KPIs — today’s response figures (median, 90th percentile, % within target, acknowledge, turnout, VRT, by hour) from the ERSS incident feed, posted to the ERSS console every minute.',
  },
  {
    name: 'erss_demand_forecast', file: 'erss_demand_forecast.py', schedule: '5 * * * *',
    title: 'ERSS · Demand forecast',
    description: 'ERSS · Demand forecast — calls per community per hour, 30 days back to 14 ahead, seasonal Poisson model (seasonal-poisson-ewma-v1), posted to ERSS every hour.',
  },
  // The console's Insights pages, one flow each, computed from the ERSS database through the
  // read-only account. The shared library (filters, forecaster, plumbing) goes in front of each
  // page's own code. Scheduled every 5 minutes to keep the views people open ready; ERSS also
  // starts them at once when a page asks for something new (services/studioInsights.js).
  {
    name: 'erss_overview', file: 'erss_overview.py', lib: ['lib/erss_insights_lib.py'], db: true, schedule: '*/5 * * * *',
    title: 'ERSS · Overview',
    description: 'ERSS · Overview — the Insights → Overview page of the ERSS console: calls by weekday and hour with next week\'s prediction, monthly and daily calls with their forecasts (Holt–Winters), and the call mix against the window before. Answers each request the console makes, from the ERSS database (read-only).',
  },
  {
    name: 'erss_performance', file: 'erss_performance.py', lib: ['lib/erss_insights_lib.py'], db: true, schedule: '*/5 * * * *',
    title: 'ERSS · Performance',
    description: 'ERSS · Performance — the Insights → Performance page and the Dashboard\'s fortnight card: response totals, the six response stages, breakdowns by zone class, priority, unit type, hour and station, the daily trend and its forecast, signal pre-empt, and ETA accuracy. Answers each request the console makes, from the ERSS database (read-only).',
  },
  {
    name: 'erss_comparison', file: 'erss_comparison.py', lib: ['lib/erss_insights_lib.py'], db: true, schedule: '*/5 * * * *',
    title: 'ERSS · Comparison',
    description: 'ERSS · Comparison — the Insights → Comparison page of the ERSS console: this window against the two before it (calls, response, within target, P1), by kind, zone, unit type and hour, and where each is heading. Answers each request the console makes, from the ERSS database (read-only).',
  },
  {
    name: 'erss_call_centre', file: 'erss_call_centre.py', lib: ['lib/erss_insights_lib.py'], db: true, schedule: '*/5 * * * *',
    title: 'ERSS · Call centre',
    description: 'ERSS · Call centre — the Insights → Call centre page of the ERSS console: calls and call handling by hour, day, source, class and complaint, with the days and hours ahead forecast. Answers each request the console makes, from the ERSS database (read-only).',
  },
  {
    name: 'erss_radial_search', file: 'erss_radial_search.py', lib: ['lib/erss_insights_lib.py'], db: true, schedule: '*/5 * * * *',
    title: 'ERSS · Radial search',
    description: 'ERSS · Radial search — the Insights → Radial search page of the ERSS console: everything inside a circle anywhere in Dubai (calls, response, kinds, sources, buildings, nearest stations, the trend and its forecast), and the demand surface behind the map. Answers each request the console makes, from the ERSS database (read-only).',
  },
  {
    name: 'erss_events', file: 'erss_events.py', lib: ['lib/erss_insights_lib.py'], db: true, schedule: '*/5 * * * *',
    title: 'ERSS · Events',
    description: 'ERSS · Events — the Events page of the ERSS console: the medical-cover plan for each planned gathering (crowd by phase and zone, patients expected, ambulance posts, exits, findings), from the call history around the venue (read-only) and the event permit read from ERSS.',
  },
  {
    name: 'erss_ai_advisory', file: 'erss_ai_advisory.py', lib: ['lib/erss_insights_lib.py'], db: true, schedule: '*/5 * * * *',
    title: 'ERSS · AI advisory',
    description: 'ERSS · AI advisory — the past-incident side of the ERSS console\'s AI advisory page: for each attended P1/P2 incident, the forecast the AI would have issued at dispatch, checked item by item against what the record shows. Answers each request the console makes, from the ERSS database (read-only).',
  },
  {
    name: 'erss_advisories', file: 'erss_advisories.py', schedule: '*/15 * * * *',
    title: 'ERSS · Advisories',
    description: 'ERSS · Advisories — service equity (distance-controlled p90), expected fleet coverage gap (MEXCLP) and signal pre-empt shortfall, run on ERSS incident, fleet and pre-empt data and posted to the ERSS advisory hub every 15 minutes. The other ERSS advisories are rules in Measurement Monitor (build-erss-rules.mjs).',
  },
];
const INPUTS = ['erss_url', 'read_key', 'push_key'];

const s = new Studio();
const log = (...m) => console.log(...m);
const state = fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE, 'utf8')) : {};
state.flows ||= {};
const save = () => fs.writeFileSync(STATE, JSON.stringify(state, null, 2));

async function folder(root, name) {
  const all = await s.all('/api/api/prefixes/');
  const parent = all.find((p) => p.full_name === root);
  if (!parent) throw new Error(`Studio has no "${root}" folder`);
  const have = all.find((p) => p.full_name === `${root}/${name}`);
  if (have) return have.id;
  const made = await s.post('/api/api/prefixes/', { name, parent: parent.id });
  log(`  + folder ${root}/${name}`);
  return made.id;
}

const inputsOf = (f) => (f.db ? [...INPUTS, 'db_dsn'] : INPUTS);

/** The function's code: the shared library (if any), the flow's own code, the call. */
function codeOf(f) {
  const read = (p) => fs.readFileSync(path.join(HERE, 'flows', p), 'utf8');
  if (!f.lib) return read(f.file);
  return [...f.lib.map(read), read(f.file), `\nresult = func(${inputsOf(f).join(', ')})\n`].join('\n');
}

function codeForm(f, prefix, { create }) {
  const fd = new FormData();
  fd.append('code', new Blob([codeOf(f)], { type: 'text/plain' }), f.file);
  fd.append('name', f.name);
  fd.append('description', f.description);
  fd.append('category', 'functions');
  fd.append('prefix', prefix);
  if (create) {
    const fields = [...inputsOf(f).map((n) => ({ name: n, attachment_type: 'IN' })), { name: 'result', attachment_type: 'OUT' }];
    fd.append('fields', new Blob([JSON.stringify(fields)], { type: 'application/json' }));
  }
  return fd;
}

async function build() {
  await s.login();
  const fnPrefix = await folder('functions', 'erss');
  const flowPrefix = await folder('flows', 'erss');
  const functions = await s.all('/api/api/functions/');
  const flows = await s.all('/api/api/flows/');
  const keys = flag('--keys');
  if (keys && (!process.env.ERSS_STUDIO_KEY || !process.env.ERSS_PUSH_KEY)) throw new Error('--keys needs ERSS_STUDIO_KEY and ERSS_PUSH_KEY');

  for (const f of FLOWS.filter((x) => !arg('--only') || x.name === arg('--only'))) {
    log(`\n${f.title}`);
    // The function: the engine's code, inputs erss_url / read_key / push_key, output result.
    let fn = functions.find((x) => x.full_name === `functions/erss/${f.name}`);
    if (fn) {
      await s.req('PATCH', `/api/api/functions/${fn.id}/`, codeForm(f, fnPrefix, { create: false }));
      log(`  ~ function functions/erss/${f.name}: code updated`);
    } else {
      fn = await s.req('POST', '/api/api/functions/', codeForm(f, fnPrefix, { create: true }));
      log(`  + function functions/erss/${f.name}`);
    }

    // The flow: one function node.
    let flow = flows.find((x) => x.full_name === `flows/erss/${f.name}`);
    if (!flow) {
      flow = await s.post('/api/api/flows/', { name: f.name, description: f.description, prefix: flowPrefix });
      log(`  + flow flows/erss/${f.name}`);
    }
    const { nodes } = await s.get(`/api/api/flows/${flow.id}/nodes/`);
    let node = nodes.find((n) => n.node_type === 'FunctionNode' && n.definition?.id === fn.id);
    if (!node) {
      node = await s.post('/api/api/nodes/', { node_type: 'FunctionNode', definition: fn.id, position: { x: 200, y: 160 }, flow: flow.id });
      log('  + node');
    }
    if (keys) {
      const datastore = {
        erss_url: { value: ERSS_URL, value_type: 'STR' },
        read_key: { value: process.env.ERSS_STUDIO_KEY, value_type: 'STR' },
        push_key: { value: process.env.ERSS_PUSH_KEY, value_type: 'STR' },
      };
      if (f.db && process.env.ERSS_DB_DSN) datastore.db_dsn = { value: process.env.ERSS_DB_DSN, value_type: 'STR' };
      if (f.db && !process.env.ERSS_DB_DSN) log('  ! ERSS_DB_DSN not set: the read-only database address is not stored');
      await s.patch(`/api/api/nodes/${node.id}/`, { datastore });
      log(`  ~ inputs: ERSS at ${ERSS_URL}, read and push keys${datastore.db_dsn ? ', read-only database' : ''} stored`);
    }

    // The schedule (an Airflow DAG). Created or updated only with --schedule; an existing one is
    // re-synced so it runs the code and inputs just stored ("Update from latest design" in Studio).
    const existing = await s.get(`/api/api/flows/${flow.id}/airflow/dag/current/`).catch(() => null);
    if (existing?.dag_id && !flag('--schedule')) {
      await s.patch(`/api/api/flows/${flow.id}/airflow/dag/current/`, { trigger_sync: true });
      log('  ~ schedule re-synced to the latest code');
    }
    if (flag('--schedule')) {
      const dag = { schedule: f.schedule, tags: ['erss'], catchup: false, description: f.description, executor: null };
      if (existing?.dag_id) {
        await s.patch(`/api/api/flows/${flow.id}/airflow/dag/current/`, { ...dag, trigger_sync: true });
        log(`  ~ schedule ${f.schedule} (UTC)`);
      } else {
        const made = await s.post(`/api/api/flows/${flow.id}/airflow/dag/`, dag);
        log(`  + schedule ${f.schedule} (UTC) → DAG ${made.dag_id}`);
      }
    }
    state.flows[f.name] = { function: fn.id, flow: flow.id, node: node.id };
    save();
  }
}

async function status() {
  await s.login();
  for (const f of FLOWS) {
    const ids = state.flows[f.name];
    if (!ids) { log(`${f.title}: not built`); continue; }
    const dag = await s.get(`/api/api/flows/${ids.flow}/airflow/dag/current/`).catch((e) => ({ error: e.message.slice(0, 120) }));
    log(`\n${f.title}  (flows/erss/${f.name})`);
    if (dag.error) { log('  no schedule yet'); continue; }
    log(`  DAG ${dag.dag_id} · schedule ${dag.schedule ?? 'none'} · ${dag.is_paused ? 'paused' : 'active'} · sync ${dag.sync_status}${dag.import_error ? ` · IMPORT ERROR ${dag.import_error}` : ''}`);
    for (const r of (dag.last_runs ?? []).slice(0, 5)) log(`  run ${r.run_id ?? r.dag_run_id ?? ''} ${r.state ?? ''} ${r.start_date ?? r.logical_date ?? ''}`);
  }
}

async function run(name) {
  await s.login();
  const ids = state.flows[name];
  if (!ids) throw new Error(`${name} is not built`);
  const r = await s.post(`/api/api/flows/${ids.flow}/airflow/dag/current/trigger/`, {});
  log(`triggered ${name}:`, JSON.stringify(r).slice(0, 300));
}

async function remove() {
  await s.login();
  for (const f of FLOWS) {
    const ids = state.flows[f.name];
    if (!ids) continue;
    await s.del(`/api/api/flows/${ids.flow}/airflow/dag/current/`).catch(() => {});
    await s.del(`/api/api/flows/${ids.flow}/`).catch((e) => log('  flow:', e.message.slice(0, 120)));
    await s.del(`/api/api/functions/${ids.function}/`).catch((e) => log('  function:', e.message.slice(0, 120)));
    delete state.flows[f.name];
    save();
    log(`- ${f.title}`);
  }
}

const main = flag('--status') ? status : flag('--remove') ? remove : arg('--run') ? () => run(arg('--run')) : build;
main().catch((e) => { console.error(e.message); process.exit(1); });
