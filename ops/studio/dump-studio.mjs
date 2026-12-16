// Snapshots Studio's Viz Builder model (renderers, data sources, cards, layouts, page templates, pages, routes, nav)
// into ops/studio/snapshot/*.json so we can see exactly what a page is made of before generating our own.
import fs from 'node:fs';
import path from 'node:path';
import { Studio } from './studio-client.mjs';

const OUT = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/(\w:)/, '$1')), 'snapshot');
const RESOURCES = ['renderers', 'data-sources', 'cards', 'card-groups', 'layouts', 'pages', 'routes', 'navigation',
  'sidebar-groups', 'sidebar-items', 'tabs', 'icons', 'filters', 'layer-compositions', 'themes'];
const s = new Studio();
await s.login();
fs.mkdirSync(OUT, { recursive: true });
for (const r of RESOURCES) {
  try { const rows = await s.all(`/api/builder/models/${r}/`); fs.writeFileSync(path.join(OUT, `${r}.json`), JSON.stringify(rows, null, 2)); console.log(r.padEnd(20), rows.length); }
  catch (e) { console.log(r.padEnd(20), 'ERR', e.message.slice(0, 120)); }
}
for (const p of ['/api/builder/page-templates/', '/api/cognus/settings/']) {
  try { const d = await s.get(p); fs.writeFileSync(path.join(OUT, p.split('/').filter(Boolean).pop() + '.json'), JSON.stringify(d, null, 2)); console.log(p, Array.isArray(d) ? d.length : (d?.count ?? 'obj')); }
  catch (e) { console.log(p, 'ERR', e.message.slice(0, 120)); }
}
