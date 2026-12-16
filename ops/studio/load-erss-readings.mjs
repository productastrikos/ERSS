// Loads ERSS's hourly readings into Studio's measurement store, against the ERSS assets the
// platform builder made (build-erss-platform.mjs): one CSV per zone and hospital, imported
// through Studio's own CSV ingestion (Data Exchange → Import), so Studio's rules engine
// (build-erss-rules.mjs) has readings to evaluate.
//
// Once the ERSS adapter is deployed, Konnekt pulls the same readings from /api/studio/timeseries
// on its own (build-erss-platform.mjs --connector) and this script is only for history or a
// gap. Until then it is how readings reach Studio.
//
//   node ops/studio/load-erss-readings.mjs                    the last 90 days
//   node ops/studio/load-erss-readings.mjs --hours 6          the last 6 hours (a top-up)
//   node ops/studio/load-erss-readings.mjs --dry              analyse only, import nothing
//   node ops/studio/load-erss-readings.mjs --replace          overwrite instead of skip
//
// Reads ERSS at ERSS_URL with ERSS_STUDIO_KEY (the adapter's read key); Studio with
// STUDIO_USER / STUDIO_PASS. Existing values are kept unless --replace: Studio's "overwrite"
// clears the whole time range a file covers, not just its rows.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Studio } from './studio-client.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const flag = (f) => args.includes(f);
const arg = (f) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : null; };

const ERSS = (process.env.ERSS_URL || 'https://erss-api.astrikos.xyz:8443').replace(/\/$/, '') + '/api/studio';
const KEY = process.env.ERSS_STUDIO_KEY || '';
if (!KEY) { console.error('ERSS_STUDIO_KEY is not set'); process.exit(1); }
const state = JSON.parse(fs.readFileSync(path.join(HERE, '.studio-state.json'), 'utf8'));
const assets = state.platform?.assets ?? {};
if (!Object.keys(assets).length) { console.error('No ERSS assets in .studio-state.json: run build-erss-platform.mjs first'); process.exit(1); }

async function erss(p) {
  const res = await fetch(ERSS + p, { headers: { 'X-Studio-Key': KEY, 'User-Agent': 'ERSS-Studio-Loader/1.0' } });
  if (!res.ok) throw new Error(`ERSS ${p} -> ${res.status}`);
  return res.json();
}

/** Every reading in the range, paged. */
async function readings(since, until) {
  const out = [];
  for (let page = 1; ; page++) {
    const q = new URLSearchParams({ since: since.toISOString(), until: until.toISOString(), page: String(page), page_size: '20000' });
    const r = await erss(`/timeseries?${q}`);
    out.push(...r.data);
    if (page * r.page_size >= r.total || !r.data.length) return out;
  }
}

async function main() {
  const until = new Date(Math.floor(Date.now() / 3_600_000) * 3_600_000);
  const hours = Number(arg('--hours')) || 90 * 24;
  const since = new Date(until.getTime() - hours * 3_600_000);
  const scope = await erss('/scope');
  const kinds = new Map([...scope.zones.map((z) => [z.ref, 'zone']), ...scope.hospitals.map((h) => [h.ref, 'hospital'])]);
  const keys = Object.fromEntries(Object.entries(scope.measurements).map(([k, list]) => [k, list.map((m) => m.key)]));

  console.log(`ERSS readings ${since.toISOString()} → ${until.toISOString()}`);
  const rows = await readings(since, until);
  // { ref: { ts: { Measurement: value } } }
  const by = new Map();
  for (const r of rows) {
    const dot = r.key.lastIndexOf('.');
    const ref = r.key.slice(0, dot), m = r.key.slice(dot + 1);
    if (!kinds.has(ref) || !assets[ref]) continue;
    if (!by.has(ref)) by.set(ref, new Map());
    const t = by.get(ref);
    if (!t.has(r.ts)) t.set(r.ts, {});
    t.get(r.ts)[m] = r.value;
  }
  console.log(`${rows.length} readings for ${by.size} assets`);

  const s = new Studio(); await s.login();
  const mode = flag('--replace') ? 'overwrite' : 'skip';
  let values = 0, failed = 0;
  for (const [ref, t] of by) {
    const cols = keys[kinds.get(ref)];
    const lines = [`timestamp,${cols.map((c) => `ERSS_${c}`).join(',')}`];
    for (const [ts, v] of [...t].sort(([a], [b]) => a.localeCompare(b))) lines.push(`${ts},${cols.map((c) => v[c] ?? '').join(',')}`);
    const fd = new FormData();
    fd.append('file', new Blob([lines.join('\n') + '\n'], { type: 'text/csv' }), `${ref}.csv`);
    fd.append('asset_id', assets[ref]);
    if (flag('--dry')) {
      const a = await s.req('POST', '/api/api/konnekt/csv-import/analyze/', fd);
      console.log(`  ${ref}: ${a.row_count} rows, ${a.identified_columns.length} measurements found, unknown [${a.unidentified_columns.map((c) => c.column ?? c).join(', ')}]`);
      continue;
    }
    fd.append('duplicate_mode', mode);
    try {
      const r = await s.req('POST', '/api/api/konnekt/csv-import/single/', fd);
      values += r.total_values_imported ?? 0;
      console.log(`  ${ref}: ${r.total_rows_processed} hours, ${r.total_values_imported} values imported, ${r.total_values_skipped ?? 0} kept, ${r.total_values_overwritten ?? 0} replaced`);
    } catch (e) {
      failed++;
      console.log(`  ${ref}: FAILED ${e.message.slice(0, 200)}`);
    }
  }
  if (!flag('--dry')) console.log(`\n${values} values imported (${mode}); ${failed} assets failed`);
  if (failed) process.exit(1);
}

main().catch((e) => { console.error(e.message); process.exit(1); });
