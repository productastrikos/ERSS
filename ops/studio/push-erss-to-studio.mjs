#!/usr/bin/env node
/**
 * Builds the ERSS dashboard in Astrikos Studio from erss-studio.spec.mjs, through Studio's own
 * REST API (the same calls Viz Manager makes). Safe to re-run: it removes what it created last
 * time (ids kept in .studio-state.json) and creates it again, so Studio always matches the spec.
 *
 *   node ops/studio/push-erss-to-studio.mjs                 # live: cards read the ERSS adapter
 *   node ops/studio/push-erss-to-studio.mjs --mode snapshot # cards hold today's numbers as static JSON
 *   node ops/studio/push-erss-to-studio.mjs --remove        # take everything ERSS out of Studio
 *   node ops/studio/push-erss-to-studio.mjs --only "Live Console"
 *
 * Environment:
 *   STUDIO_URL       default https://studio.demo.holasia.ai
 *   STUDIO_USER / STUDIO_PASS   a Studio admin
 *   ERSS_ADAPTER_URL default https://erss-api.astrikos.xyz:8443/api/studio
 *   ERSS_STUDIO_KEY  the STUDIO_API_KEY set on the ERSS server (live mode; snapshot reads with it too)
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Studio } from './studio-client.mjs';
import { pages as SPEC, PREFIX, DUBAI } from './erss-studio.spec.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const STATE = path.join(HERE, '.studio-state.json');
const ADAPTER = (process.env.ERSS_ADAPTER_URL || 'https://erss-api.astrikos.xyz:8443/api/studio').replace(/\/$/, '');
const KEY = process.env.ERSS_STUDIO_KEY || '';
const ML_RESULTS = path.join(HERE, 'data', 'ml-results.json');
let mlResults;
const ml = () => (mlResults ??= JSON.parse(fs.readFileSync(ML_RESULTS, 'utf8')));

const args = process.argv.slice(2);
const flag = (f) => args.includes(f);
const opt = (f, d) => (args.includes(f) ? args[args.indexOf(f) + 1] : d);
const MODE = opt('--mode', 'live');
const ONLY = opt('--only', null);
if (!['live', 'snapshot'].includes(MODE)) throw new Error('--mode is live or snapshot');
const needsAdapter = SPEC.filter((p) => !ONLY || p.name === ONLY).some((p) => p.cards.some((c) => c.src));
if (MODE === 'live' && needsAdapter && !KEY && !flag('--remove')) throw new Error('Live mode needs ERSS_STUDIO_KEY (the STUDIO_API_KEY on the ERSS server)');

const s = new Studio();
const log = (...m) => console.log(...m);
const loadState = () => (fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE, 'utf8')) : { pages: {} });
const saveState = (st) => fs.writeFileSync(STATE, JSON.stringify(st, null, 2));

// ── Removing what an earlier run made ────────────────────────────────────────

async function removeQuietly(kind, id) {
  try { await s.del(`/api/builder/${kind}/${id}/`); return true; }
  catch (e) { if (e.status !== 404) log(`  ! could not delete ${kind} ${id}: ${e.message.slice(0, 160)}`); return false; }
}

async function removePage(rec) {
  for (const id of rec.navigation || []) await removeQuietly('models/navigation', id);
  if (rec.page) await removeQuietly('models/pages', rec.page);
  if (rec.template) await removeQuietly('page-templates', rec.template);
  if (rec.layout) await removeQuietly('models/layouts', rec.layout);
  for (const id of rec.cards || []) await removeQuietly('models/cards', id);
  for (const id of rec.dataSources || []) await removeQuietly('models/data-sources', id);
}

// ── Building one page ────────────────────────────────────────────────────────

function cardConfig(card) {
  const header = { header_enable: { enable: true, title: true, expand: true, show_title: true, show_icon: { icon: { Icon: '', color: '', background_color: '' } } } };
  const base = { view: 'view_1', card: header, ...(card.config || {}) };
  switch (card.renderer) {
    case 'iframe':
      return { url: card.url };
    case 'table':
      return { ...base, sortable: true, searchable: true, pagination: { enable: true, align: 'center', pageSize: card.config?.pageSize ?? 10 } };
    case 'Scatterplot Map':
      return {
        ...base, view: 'carto-dark', latField: 'lat', lngField: 'lng',
        centerLat: DUBAI.lat, centerLng: DUBAI.lng, initialZoom: DUBAI.zoom,
        filled: true, stroked: true, opacity: 0.9, fillColor: card.map?.fillColor ?? '#ef4444',
        radiusScale: card.map?.radiusScale ?? 100, radiusMinPixels: 5, radiusMaxPixels: 14,
        onMarkerClickAction: 'popup', onMarkerClickTooltipMode: 'custom', onMarkerClickTemplate: card.map?.popup ?? '{name}',
      };
    default:
      return base;
  }
}

/** [row, col, rowSpan, colSpan] → Studio's cell indices (row-major, 12 wide) and coordinates. */
function block(at, cols) {
  const [row, col, rs, cs] = at;
  const r2 = row + rs - 1, c2 = col + cs - 1;
  return {
    top_left: (row - 1) * cols + col,
    bottom_right: (r2 - 1) * cols + c2,
    coordinates: { top_left: { x: row, y: col }, bottom_right: { x: r2, y: c2 } },
  };
}

async function adapterData(src) {
  const res = await fetch(ADAPTER + src, { headers: KEY ? { 'X-Studio-Key': KEY } : {} });
  if (!res.ok) throw new Error(`ERSS adapter ${src} answered ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return res.json();
}

async function buildPage(spec, renderers, sidebarGroup, rec) {
  const COLS = 12;
  rec.cards = []; rec.dataSources = []; rec.navigation = [];

  const cards = [];
  for (const c of spec.cards) {
    const renderer = renderers.get(c.renderer);
    if (!renderer) throw new Error(`Studio has no renderer named "${c.renderer}"`);
    let dataSource = null;
    if (c.ml) {
      // Studio's own ML output (train-erss-models.mjs), published as it stands at push time.
      dataSource = await s.post('/api/builder/models/data-sources/', { name: `${PREFIX}${spec.name} · ${c.title}`, api_type: 'json', static_data: c.ml(ml()) });
      rec.dataSources.push(dataSource.id);
    } else if (c.src) {
      const dsName = `${PREFIX}${spec.name} · ${c.title}`;
      const body = MODE === 'live'
        ? { name: dsName, api_type: 'external', external_url: ADAPTER + c.src, method: 'GET', payload_template: {}, headers_template: { 'X-Studio-Key': KEY } }
        : { name: dsName, api_type: 'json', static_data: await adapterData(c.src) };
      dataSource = await s.post('/api/builder/models/data-sources/', body);
      rec.dataSources.push(dataSource.id);
    }
    const card = await s.post('/api/builder/models/cards/', {
      title: c.title,
      type: renderer.type,
      renderer: renderer.id,
      data_source: dataSource?.id ?? null,
      renderer_config: cardConfig(c),
      enable_fullscreen: true,
      auto_reload: MODE === 'live' && !!c.src,
      reload_interval: 30,
    });
    rec.cards.push(card.id);
    cards.push({ spec: c, card });
  }

  const layout = await s.post('/api/builder/models/layouts/', {
    name: `${PREFIX}${spec.name}`,
    grid_columns: COLS,
    grid_rows: spec.rows,
    is_scrollable: true,
    row_height_rem: (spec.rows * 1.63).toFixed(2),
    blocks: cards.map(({ spec: c }) => block(c.at, COLS)),
  });
  rec.layout = layout.id;

  // Blocks come back with ids; match them to cards by position.
  if ((layout.blocks || []).length !== cards.length) throw new Error(`Layout came back with ${layout.blocks?.length} blocks for ${cards.length} cards`);
  const blockId = new Map(layout.blocks.map((b) => [`${b.top_left}-${b.bottom_right}`, b.id]));
  const template = await s.post('/api/builder/page-templates/', {
    name: `${PREFIX}${spec.name}`,
    type: 'DefaultPageTemplate',
    sidebar_group: sidebarGroup,
    layout_id: layout.id, // the Page Builder sends layout_id + mappings (not layout / card_mappings)
    is_date_range_enabled: false,
    is_pdf_enabled: true,
    mappings: cards.map(({ spec: c, card }) => {
      const b = block(c.at, COLS);
      return { page: 1, block_id: blockId.get(`${b.top_left}-${b.bottom_right}`), card_id: card.id };
    }),
  });
  rec.template = template.id;

  const page = await s.post('/api/builder/models/pages/', {
    page_template: template.id, asset: null, is_nav: true, nav_custom_name: `${PREFIX}${spec.name}`, nav_name_source: 'custom',
  });
  rec.page = page.id;

  // is_nav makes Studio add the page to Viz's sidebar itself; we only set its place in the list.
  const route = (await s.all('/api/builder/models/routes/')).find((r) => r.page === page.id);
  const nav = route && (await s.all('/api/builder/models/navigation/')).find((n) => n.route === route.id);
  if (nav) await s.patch(`/api/builder/models/navigation/${nav.id}/`, { order: spec.order ?? 0, is_default: !!spec.isDefault && flag('--default') });
  else log('  ! no sidebar entry appeared for this page; map it in Viz Manager → Navigation');
  return { page, template, layout, cards: cards.length };
}

// ── Main ─────────────────────────────────────────────────────────────────────

await s.login();
log(`Studio ${s.base} · mode ${MODE} · adapter ${ADAPTER}`);
const state = loadState();
const wanted = SPEC.filter((p) => !ONLY || p.name === ONLY);

for (const p of wanted) {
  if (state.pages[p.name]) { log(`- removing previous "${p.name}"`); await removePage(state.pages[p.name]); delete state.pages[p.name]; saveState(state); }
}
if (flag('--remove')) { log('Removed.'); process.exit(0); }

const titles = SPEC.flatMap((p) => p.cards.map((c) => c.title));
const dupes = titles.filter((t, i) => titles.indexOf(t) !== i);
if (dupes.length) throw new Error(`Studio needs unique card titles; repeated in the spec: ${[...new Set(dupes)].join(', ')}`);

const renderers = new Map((await s.all('/api/builder/models/renderers/')).map((r) => [r.name, r]));
const groups = await s.all('/api/builder/models/sidebar-groups/');
const sidebarGroup = (groups.find((g) => g.name === 'Default') || groups[0])?.id ?? null;

for (const p of wanted) {
  log(`+ building "${p.name}" (${p.cards.length} cards)`);
  const rec = {};
  state.pages[p.name] = rec;
  try {
    const r = await buildPage(p, renderers, sidebarGroup, rec);
    log(`  page ${r.page.id} · template ${r.template.id} · ${r.cards} cards`);
  } finally {
    saveState(state); // whatever was created is on record, so the next run can remove it
  }
}
log(`\nDone. Open ${s.base}/platform/viz and pick "${PREFIX}…" in the sidebar.`);
