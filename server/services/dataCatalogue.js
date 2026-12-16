/**
 * The Data sources page: every API the console's subsystems read, and where its data comes
 * from right now. Three kinds of data:
 *
 *   studio  analytics computed by an Astrikos Studio flow, with ERSS as the labelled fallback
 *           (services/analyticsSource.js, services/studioInsights.js)
 *   model   a prediction made by one of Studio's ML models (services/studioPredict.js)
 *   live    ERSS's live operations: dispatch, ambulances, calls, the record. Not analytics:
 *           these are the system of record and stay in ERSS by design.
 *   erss    analytics still computed by ERSS, not yet moved to Studio
 *
 * The list is the console's own (web/src/console/pages/*): one row per API a page reads.
 */

import { status as sourceStatus, FEATURES } from './analyticsSource.js';
import { status as bridgeStatus, flowLink, latest } from './studioBridge.js';
import { queueStats } from './studioInsights.js';
import { predictionStats, currentModels, backtest, lastBacktest } from './studioPredict.js';

/** Scheduled Studio flows that are not page flows: their feature, and their Studio path. */
const SCHEDULED = {
  'kpi.today': { path: 'flows/erss/erss_live_kpis', schedule: 'every minute' },
  'demand.forecast': { path: 'flows/erss/erss_demand_forecast', schedule: 'hourly' },
  advisories: { path: 'flows/erss/erss_advisories', schedule: 'every 15 min' },
  'advisories.rules': { path: null, schedule: 'Measurement Monitor rules, read every pull' },
};
const PAGE_FLOW = {
  'insights.overview': 'flows/erss/erss_overview',
  'insights.performance': 'flows/erss/erss_performance',
  'insights.comparison': 'flows/erss/erss_comparison',
  'insights.callcentre': 'flows/erss/erss_call_centre',
  'insights.radial': 'flows/erss/erss_radial_search',
  'insights.events': 'flows/erss/erss_events',
  'insights.advisory': 'flows/erss/erss_ai_advisory',
};

/** [subsystem, API, what it carries, kind, feature] */
const APIS = [
  ['Dashboard', 'GET /api/live/summary', 'Today’s response KPIs: median, 90th percentile, within target', 'studio', 'kpi.today'],
  ['Dashboard', 'GET /api/insights/performance', 'Today by hour: the expected profile', 'studio', 'insights.performance'],
  ['Dashboard', 'GET /api/incidents · /api/units · /api/feed', 'Incidents, ambulances and the activity feed', 'live'],
  ['Dashboard', 'GET /api/dispatch/rules', 'Automatic dispatch rules', 'live'],
  ['Live operations', 'GET /api/live/* · /api/units · websocket', 'The live map: incidents, ambulances, routes, cameras', 'live'],
  ['Live operations', 'GET /api/insights/playbook', 'The recorded corpus and how complete it is', 'erss'],
  ['Events', 'GET /api/events', 'Planned gatherings and their status', 'live'],
  ['Events', 'GET /api/events/:ref/plan', 'The medical-cover plan: hotspots, posts, hospitals', 'studio', 'insights.events'],
  ['Insights · Overview', 'GET /api/insights/almanac · monthly · daily · call-types', 'Calls by hour, month and day, call mix, forecasts', 'studio', 'insights.overview'],
  ['Insights · Radial search', 'GET /api/insights/radial', 'Everything inside a circle, and its forecast', 'studio', 'insights.radial'],
  ['Insights · Radial search', 'GET /api/insights/geo', 'The demand surface: hexagons, heatmap, time-lapse', 'studio', 'insights.radial'],
  ['Insights · Comparison', 'GET /api/insights/compare', 'This window against the ones before', 'studio', 'insights.comparison'],
  ['Insights · Call centre', 'GET /api/insights/call-centre', 'Call handling by hour, source and class, forecast', 'studio', 'insights.callcentre'],
  ['Insights · Performance', 'GET /api/insights/performance · eta-accuracy', 'Response stages, stations, pre-emption, ETA accuracy', 'studio', 'insights.performance'],
  ['Insights · Replay', 'GET /api/insights/replayable · replay/:ref', 'A recorded incident played back', 'live'],
  ['Insights · AI advisory', 'GET /api/live/advisory/past · incidents/:ref/foresight/retro', 'Past incidents: what the AI would have said, against what happened', 'studio', 'insights.advisory'],
  ['Insights · AI advisory', 'GET /api/live/incidents/:ref/foresight → ml', 'Predicted response time and target, per incident', 'model'],
  ['Insights · AI advisory', 'GET /api/live/advisory/incidents · incidents/:ref/foresight', 'Live incidents: the alerts about to be raised, as the story moves', 'live'],
  ['Command Centre', 'GET /api/advisories', 'AI advisories: equity, coverage, pre-empt', 'studio', 'advisories'],
  ['Command Centre', 'GET /api/advisories', 'AI advisories: demand anomaly, response breach, hospital load', 'studio', 'advisories.rules'],
  ['Command Centre', 'GET /api/analytics/demand', 'Demand forecast by community and hour', 'studio', 'demand.forecast'],
  ['Command Centre', 'GET /api/analytics/risk · anomaly · equity · coverage · crowd · preempt', 'Analytics tab reports', 'erss'],
  ['Command Centre', 'GET /api/ranking', 'Zone ranking', 'erss'],
  ['Command Centre', 'GET /api/incidents/* · assignments/*', 'Call taking, triage, dispatch, hospital choice', 'live'],
  ['Reports', 'GET /api/reports/*', 'Incident reports (PDF, Excel)', 'live'],
];

export async function catalogue({ withBacktest = false } = {}) {
  const sources = sourceStatus();
  const [queues, predictions, models, bt, allModels] = await Promise.all([
    queueStats().catch(() => []),
    predictionStats().catch(() => null),
    currentModels().catch(() => ({})),
    withBacktest ? backtest().catch((err) => ({ error: err.message })) : lastBacktest(),
    latest(['model']).catch(() => []),
  ]);
  const queueByFeature = Object.fromEntries(queues.map((q) => [q.feature, q]));

  const flowOf = (feature) => {
    const path = PAGE_FLOW[feature] ?? SCHEDULED[feature]?.path ?? null;
    return path ? { path, link: flowLink(path), schedule: PAGE_FLOW[feature] ? 'every 5 min, and on demand' : SCHEDULED[feature]?.schedule } : null;
  };

  const apis = APIS.map(([subsystem, api, what, kind, feature]) => {
    const row = { subsystem, api, what, kind, feature: feature ?? null };
    if (kind === 'studio') {
      const s = sources.features[feature] ?? {};
      const f = FEATURES[feature] ?? {};
      const q = queueByFeature[feature];
      Object.assign(row, {
        studio: f.studio ?? null, flow: flowOf(feature), mode: s.mode ?? 'auto', freshSec: f.freshSec ?? null,
        source: s.source ?? null, reason: s.reason ?? null, since: s.since ?? null, servedAt: s.servedAt ?? null,
        lastStudioAt: s.lastStudioAt ?? q?.lastAnswer ?? null,
        queue: q ? { waiting: q.waiting, active: q.active, answers: q.answers, msP50: q.msP50, lastAsked: q.lastAsked } : null,
      });
    } else if (kind === 'model') {
      const m = models.responseTime?.payload;
      Object.assign(row, {
        studio: m?.execution ?? 'ERSS · Response time & target breach',
        source: predictions?.lastAt ? 'studio' : null, lastStudioAt: predictions?.lastAt ?? null,
        // Both models did no better than the plain baseline on recent responses: held back.
        reason: bt && !bt.error && bt.responsePasses === false && bt.targetPasses === false ? 'model-failed-check' : null,
        model: m ? `${m.algorithm ?? 'XGBoost'} · ${m.modelFile}` : null,
      });
    }
    return row;
  });

  // Every ERSS model Studio holds (forecast, surge, response time, target breach).
  const modelCards = allModels.map((r) => ({
    key: r.key, execution: r.payload.execution, task: r.payload.task, algorithm: r.payload.algorithm, file: r.payload.modelFile,
    trainedAt: r.computedAt, metrics: r.payload.metrics, target: r.payload.target, features: r.payload.features, trainSamples: r.payload.trainSamples,
  }));

  const studioRows = apis.filter((a) => a.kind === 'studio');
  return {
    at: new Date().toISOString(),
    bridge: bridgeStatus(),
    summary: {
      apis: apis.length,
      studio: studioRows.length,
      onStudioNow: studioRows.filter((a) => a.source === 'studio').length,
      fallback: studioRows.filter((a) => a.source === 'erss').length,
      notAskedYet: studioRows.filter((a) => !a.source).length,
      model: apis.filter((a) => a.kind === 'model').length,
      live: apis.filter((a) => a.kind === 'live').length,
      erss: apis.filter((a) => a.kind === 'erss').length,
    },
    apis,
    flows: queues,
    ml: { models: modelCards, predictions, backtest: bt },
  };
}
