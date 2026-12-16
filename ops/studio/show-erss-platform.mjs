#!/usr/bin/env node
/**
 * Lists everything ERSS has in Astrikos Studio, read live from Studio's API: the data model,
 * the KPIs and their state, the ML executions with every trained model and its scores, the
 * Konnekt connector and the Viz pages. Read-only.
 *
 *   node ops/studio/show-erss-platform.mjs
 *
 * Useful because this Studio's menu does not open the ML execution pages (/execution/<id>
 * returns to the console), so the trained models and their metrics are only visible here,
 * on the ERSS · AI & Forecasts page, and in Studio's API.
 */
import { Studio } from './studio-client.mjs';

const s = new Studio();
await s.login();
const line = (t) => console.log(`\n${t}\n${'─'.repeat(t.length)}`);

line('Data model (Asset Repository / Asset Inventory)');
const cats = await s.all('/api/api/asset-profile-categories/');
const cat = cats.find((c) => c.code === 'ERSS');
console.log(`Category: ${cat?.name ?? '— missing'} (${cat?.code ?? ''})`);
const profiles = (await s.all('/api/api/asset-profiles/')).filter((p) => p.name.startsWith('ERSS '));
for (const p of profiles) {
  console.log(`Profile:  ${p.name.padEnd(20)} category ${p.category?.name ?? '—'} · measurements ${p.measurements.map((m) => `${m.key} [${m.unit?.technical_unit ?? '?'}]`).join(', ')}`);
}
const assets = (await s.all('/api/api/assets/')).filter((a) => profiles.some((p) => p.id === (a.profile?.id ?? a.profile)));
const byProfile = Object.fromEntries(profiles.map((p) => [p.name, assets.filter((a) => (a.profile?.id ?? a.profile) === p.id).length]));
console.log(`Assets:   ${assets.length} — ${Object.entries(byProfile).map(([k, v]) => `${v} ${k.replace('ERSS ', '')}`).join(', ')}`);

line('KPIs (KPI Manager → folder erss)');
for (const k of (await s.all('/api/api/kpis/')).filter((x) => x.full_name?.startsWith('kpi/erss/'))) {
  const v = k.latest_value == null ? '—' : `${k.latest_value} ${k.formula_definition?.output?.unit ?? ''}`;
  console.log(`${k.name.padEnd(42)} ${k.asset_scope.padEnd(8)} every ${k.cadence_seconds / 60} min · ${k.health ?? (k.is_active ? 'running' : 'stopped')} · latest ${v}`);
}

line('ML (Execution flows and trained models)');
const execs = (await s.all('/api/v2/execution-flows/')).filter((e) => e.name.startsWith('ERSS'));
const models = (await s.get('/api/v2/execution-flows/ml-models/')).models || [];
for (const e of execs) {
  console.log(`${e.name}  (${e.id})`);
  console.log(`  data: ${e.csv_metadata?.filename ?? '—'} · ${e.analysis_results?.row_count ?? '?'} rows × ${e.analysis_results?.column_count ?? '?'} columns`);
  for (const [key, r] of Object.entries(e.training_results || {})) {
    const m = Object.entries(r.metrics || {}).map(([n, x]) => `${n} ${typeof x === 'number' ? Math.round(x * 1000) / 1000 : x}`).join(', ');
    console.log(`  model ${key}: ${r.model_path?.split('/').pop()} · ${m}`);
  }
  const files = models.filter((m) => m.flow_name === e.name).map((m) => m.filename);
  console.log(`  model files kept by Studio: ${files.length}`);
}

line('Konnekt');
const conn = (await s.all('/api/api/konnekt/connectors/')).find((c) => c.name === 'ERSS Operations');
console.log(conn ? `ERSS Operations · ${conn.status} · ${conn.data_points_count ?? 0} points · ${conn.mappings_count} mappings` : 'ERSS Operations: not created yet (needs the ERSS adapter deployed)');

line('Viz pages');
for (const n of (await s.all('/api/builder/models/navigation/')).filter((x) => x.name.startsWith('ERSS')).sort((a, b) => a.order - b.order)) {
  console.log(`${n.name.padEnd(32)} ${s.base}/platform/viz → ${n.path.split('?')[0]}`);
}
