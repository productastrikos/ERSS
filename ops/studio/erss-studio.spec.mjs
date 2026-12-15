// What ERSS looks like in Astrikos Studio: pages, the cards on each, where every card sits
// on Studio's 12-column grid, and which ERSS endpoint feeds it. push-erss-to-studio.mjs turns
// this into Studio data sources, cards, layouts, page templates, pages and navigation.
//
// Card titles must be unique across the whole of Studio, so no two cards here share one.
// Grid: `at: [row, col, rowSpan, colSpan]`, 1-based, 12 columns. One row ≈ 26 px.
// Data: `src` is a path on the ERSS Studio adapter (server/routes/studio.js), read through
// Studio's own backend with the X-Studio-Key header. `url` on an iframe card is a full URL.
// `ml` builds the card from data/ml-results.json — the output of Studio's own ML engine
// (train-erss-models.mjs) — and is published as a static JSON data source.

export const PREFIX = 'ERSS · ';
export const DUBAI = { lat: 25.15, lng: 55.3, zoom: 9.6 };

const sum = (a) => a.reduce((n, x) => n + x, 0);
const round = (x, d = 0) => Math.round(x * 10 ** d) / 10 ** d;
const day = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });

export const pages = [
  {
    name: 'Command Overview',
    order: 0,
    isDefault: true,
    rows: 70,
    cards: [
      // The console's KPI strip: one tile per headline number.
      { title: 'Calls today', renderer: 'Metric Basic', src: '/kpi/calls', at: [1, 1, 9, 2] },
      { title: 'Within target', renderer: 'Metric Basic', src: '/kpi/within_target', at: [1, 3, 9, 2] },
      { title: 'Median response', renderer: 'Metric Basic', src: '/kpi/response_p50', at: [1, 5, 9, 2] },
      { title: 'Ambulances available', renderer: 'Metric Basic', src: '/kpi/units_available', at: [1, 7, 9, 2] },
      { title: 'Active incidents', renderer: 'Metric Basic', src: '/kpi/active_incidents', at: [1, 9, 9, 2] },
      { title: 'AI dispatch time saved', renderer: 'Metric Basic', src: '/kpi/ai_saved', at: [1, 11, 9, 2] },
      { title: 'Ambulances, live', renderer: 'Scatterplot Map', src: '/map/units', at: [10, 1, 24, 8], map: { fillColor: '#ef4444', radiusScale: 120, popup: '{name} ({ref}) · {status} · {station}' } },
      { title: 'Fleet status', renderer: 'Metric Doughnut', src: '/fleet', at: [10, 9, 24, 4] },
      { title: 'Median response today', renderer: 'Metric Line', src: '/response-trend', at: [34, 1, 14, 6] },
      { title: 'Open incidents by priority', renderer: 'Metric Bar', src: '/active', at: [34, 7, 14, 6] },
      { title: 'Hospital emergency departments', renderer: 'table', src: '/hospitals', at: [48, 1, 22, 6], config: { pageSize: 8 } },
      { title: 'Live event feed', renderer: 'table', src: '/feed', at: [48, 7, 22, 6], config: { pageSize: 8 } },
    ],
  },
  {
    name: 'Performance & Insights',
    order: 1,
    rows: 56,
    cards: [
      { title: 'Responses within target', renderer: 'Metric Basic', src: '/kpi/within_target', at: [1, 1, 8, 3] },
      { title: 'Median response time', renderer: 'Metric Basic', src: '/kpi/response_p50', at: [1, 4, 8, 3] },
      { title: '90th percentile response', renderer: 'Metric Basic', src: '/kpi/response_p90', at: [1, 7, 8, 3] },
      { title: 'Crew acknowledge time', renderer: 'Metric Basic', src: '/kpi/acknowledge_p50', at: [1, 10, 8, 3] },
      { title: 'Calls per day, last 30 days', renderer: 'Metric Line', src: '/daily?days=30', at: [9, 1, 16, 12] },
      { title: 'Call types, last 90 days', renderer: 'Metric Pie', src: '/call-types', at: [25, 1, 18, 6] },
      { title: 'Hospitals and ED load', renderer: 'Scatterplot Map', src: '/map/hospitals', at: [25, 7, 18, 6], map: { fillColor: '#3b82f6', radiusScale: 150, popup: '{name} · ED load {edLoadPct}% · diversion {onDiversion}' } },
      { title: 'Ambulance stations', renderer: 'table', src: '/map/stations', at: [43, 1, 14, 12], config: { pageSize: 6 } },
    ],
  },
  {
    // Everything on this page was computed by Studio's ML engine (Execution flows), not by ERSS.
    name: 'AI & Forecasts',
    order: 2,
    rows: 58,
    cards: [
      { title: 'Forecast calls, next 7 days', renderer: 'Metric Basic', at: [1, 1, 8, 3], ml: (r) => ({
        title: 'Forecast calls, next 7 days', value: sum(r.forecast.points.slice(0, 7).map((p) => p.calls)), unit: 'calls',
        description: `Studio ML · Prophet · from ${day(r.forecast.points[0].date)}` }) },
      { title: 'Forecast accuracy', renderer: 'Metric Basic', at: [1, 4, 8, 3], ml: (r) => ({
        title: 'Forecast accuracy', value: round(100 - r.models.forecast.metrics.MAPE, 1), unit: '%',
        description: `Held-out days · MAE ${round(r.models.forecast.metrics.MAE)} calls/day` }) },
      { title: 'Surge hours, last 7 days', renderer: 'Metric Basic', at: [1, 7, 8, 3], ml: (r) => ({
        title: 'Surge hours, last 7 days', value: r.surge.surges, unit: 'hours',
        description: `Isolation Forest · ${r.surge.unusual} unusual of ${r.surge.hours}` }) },
      { title: 'Response time model error', renderer: 'Metric Basic', at: [1, 10, 8, 3], ml: (r) => ({
        title: 'Response time model error', value: round(r.models.response_time.metrics.MAE), unit: 's',
        description: `XGBoost · R² ${round(r.models.response_time.metrics.R2, 2)} on held-out incidents` }) },
      { title: 'Daily calls and 14-day forecast', renderer: 'Metric Line', at: [9, 1, 18, 12], ml: (r) => {
        const dates = [...r.actual_daily.map((p) => p.date), ...r.forecast.points.map((p) => p.date)];
        const actual = new Map(r.actual_daily.map((p) => [p.date, p.calls]));
        const fc = new Map(r.forecast.points.map((p) => [p.date, p.calls]));
        fc.set(r.actual_daily.at(-1).date, r.actual_daily.at(-1).calls); // join the two lines
        return {
          title: 'Daily calls: last 4 weeks and Studio\'s 14-day forecast',
          // One headline number: the card has room for one above the chart.
          kpi: [{ name: 'Forecast, next 14 days', value: sum(r.forecast.points.map((p) => p.calls)), unit: 'calls' }],
          series: [
            { name: 'Actual', data: dates.map((d) => ({ time: d.slice(5), value: actual.get(d) ?? null })) },
            { name: 'Forecast', data: dates.map((d) => ({ time: d.slice(5), value: fc.get(d) ?? null })) },
          ],
        };
      } },
      // The bar card draws each series in its own colour (not per bar), so surges are a series.
      { title: 'Calls per hour, surge hours flagged', renderer: 'Metric Bar', at: [27, 1, 18, 8], ml: (r) => ({
        title: 'Calls per hour, last 7 days',
        kpi: [{ name: 'Surge hours flagged by Studio', value: r.surge.surges, unit: 'hours' }],
        series: [
          { name: 'Calls', data: r.surge.rows.map((h) => ({ time: h.ts.slice(5, 13), value: h.kind === 'surge' ? 0 : h.calls })) },
          { name: 'Surge hour', data: r.surge.rows.map((h) => ({ time: h.ts.slice(5, 13), value: h.kind === 'surge' ? h.calls : 0 })) },
        ],
      }) },
      { title: 'Surge hours flagged by Studio', renderer: 'table', at: [27, 9, 18, 4], config: { pageSize: 7 }, ml: (r) => r.surge.rows.filter((h) => h.kind === 'surge').reverse().map((h) => ({
        Hour: h.ts.slice(5, 16), Calls: h.calls, Typical: h.typical, 'P1 calls': h.p1_calls })) },
      { title: 'Studio ML models for ERSS', renderer: 'table', at: [45, 1, 14, 12], config: { pageSize: 6 }, ml: (r) => [
        ['forecast', 'Demand forecast', `MAPE ${round(r.models.forecast.metrics.MAPE, 1)}% · MAE ${round(r.models.forecast.metrics.MAE)} calls/day`],
        ['surge', 'Surge detection', `${r.models.surge.metrics.anomalies_detected} of ${r.models.surge.metrics.total_samples} training hours unusual`],
        ['response_time', 'Response time', `R² ${round(r.models.response_time.metrics.R2, 3)} · MAE ${round(r.models.response_time.metrics.MAE)} s`],
        ['target_breach', 'Target met / missed', `accuracy ${round(r.models.target_breach.metrics.accuracy * 100, 1)}% · F1 ${round(r.models.target_breach.metrics.f1_score, 3)}`],
      ].map(([k, use, score]) => ({ Model: use, Execution: r.models[k].execution, Task: r.models[k].task_type, Algorithm: r.models[k].model_type, Score: score, Trained: r.models[k].trained_at.slice(0, 10) })) },
    ],
  },
  // The ERSS console itself, inside Studio: every screen exactly as it is, signed in as usual.
  { name: 'Live Console', order: 3, rows: 40, cards: [{ title: 'ERSS live console', renderer: 'iframe', url: 'https://erss.astrikos.xyz:8443/', at: [1, 1, 40, 12] }] },
  { name: 'Field & Citizen App', order: 4, rows: 40, cards: [{ title: 'ERSS mobile app', renderer: 'iframe', url: 'https://erss.astrikos.xyz:8443/app', at: [1, 1, 40, 12] }] },
];
