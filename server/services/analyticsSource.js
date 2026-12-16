/**
 * Studio first, ERSS as the fallback — the one rule every analytic value on the console follows.
 *
 * Astrikos Studio computes ERSS's analytics (ops/studio/flows/*.py, run by Studio on a schedule)
 * and sends the results here (services/studioBridge.js). For each value this module decides,
 * every time it is asked, which source to serve:
 *
 *   Studio's latest result, while it is fresh (younger than the value's freshness window,
 *   not past its own valid_until, and about the right period — "today" means today);
 *   otherwise ERSS's own calculation, the engines that computed it before Studio did.
 *
 * Every value goes out with its provenance — { source: 'studio', name, computedAt } or
 * { source: 'erss', reason } — and the console shows it on the card and in the status bar.
 * A view scoped to some zones is always computed by ERSS: Studio computes the emirate.
 *
 * While Studio is serving a value, ERSS still computes it every few minutes in the background
 * and records how far apart the two are (the shadow check), so a disagreement is seen before
 * anyone relies on it. If Studio's results for a value stay out of date for ten minutes, the
 * console gets an alert; another when they are back.
 *
 * ANALYTICS_SOURCE (auto | studio | local) and ANALYTICS_SOURCE_OVERRIDES switch it, per value.
 */

import { env } from '../config/env.js';
import { logger } from '../lib/logger.js';
import { nowMs } from '../lib/clock.js';
import { emitTo, room } from '../realtime/index.js';
import { latestOne, studioEvents } from './studioBridge.js';
import { raise } from './alerts.js';

const MIN = 60_000;

/**
 * Every value Studio computes for the console. `type`/`key` = the Studio result that carries
 * it; `freshSec` = how old it may be and still be served; `compare` = the shadow check.
 */
export const FEATURES = {
  'kpi.today': {
    label: 'Today’s response KPIs',
    studio: 'ERSS · Live KPIs',
    type: 'kpi.value', key: 'live:today',
    freshSec: 180,
    shadowSec: 300,
    compare: {
      calls: { abs: 3, rel: 0.02 }, responded: { abs: 3, rel: 0.02 },
      responseP50Sec: { abs: 5 }, responseP90Sec: { abs: 10 }, withinTargetPct: { abs: 1 },
      acknowledgeP50Sec: { abs: 5 }, turnoutMeanSec: { abs: 5 }, vrtP50Sec: { abs: 10 },
    },
  },
  'demand.forecast': {
    label: 'Demand forecast',
    studio: 'ERSS · Demand forecast',
    type: 'forecast', key: 'communities:hourly-demand',
    freshSec: 2 * 3600,
  },
  // Equity, coverage gap and pre-empt shortfall: the flows/erss/erss_advisories flow, every 15 min.
  advisories: {
    label: 'Advisories: equity, coverage, pre-empt',
    studio: 'ERSS · Advisories',
    type: 'advisory', key: 'erss:advisories',
    freshSec: 45 * 60,
  },
  // Demand anomaly, response breach, within-target drop, hospital load: Studio's rules engine
  // (Measurement Monitor), read back by the bridge. Fresh while Studio keeps evaluating them.
  'advisories.rules': {
    label: 'Advisories: Studio rules',
    studio: 'ERSS · Studio rules',
    type: 'advisory', key: 'erss:rules',
    freshSec: 2 * 3600,
  },
  // The console's pages: one Studio flow per page, one answer per request
  // (services/studioInsights.js decides per request; these entries carry the page's status).
  'insights.overview': {
    label: 'Insights: Overview',
    studio: 'ERSS · Overview',
    type: 'insight', key: null,
    freshSec: 10 * 60,
  },
  'insights.performance': {
    label: 'Insights: Performance and Dashboard',
    studio: 'ERSS · Performance',
    type: 'insight', key: null,
    freshSec: 10 * 60,
  },
  'insights.comparison': {
    label: 'Insights: Comparison',
    studio: 'ERSS · Comparison',
    type: 'insight', key: null,
    freshSec: 10 * 60,
  },
  'insights.callcentre': {
    label: 'Insights: Call centre',
    studio: 'ERSS · Call centre',
    type: 'insight', key: null,
    freshSec: 10 * 60,
  },
  'insights.radial': {
    label: 'Insights: Radial search',
    studio: 'ERSS · Radial search',
    type: 'insight', key: null,
    freshSec: 10 * 60,
  },
  'insights.events': {
    label: 'Events: medical-cover plans',
    studio: 'ERSS · Events',
    type: 'insight', key: null,
    freshSec: 10 * 60,
  },
  'insights.advisory': {
    label: 'AI advisory: past incidents',
    studio: 'ERSS · AI advisory',
    type: 'insight', key: null,
    freshSec: 10 * 60,
  },
};

export function modeOf(feature) {
  const o = env.studio.sourceOverrides.map((s) => s.split('=')).find(([k]) => k?.trim() === feature);
  const m = (o?.[1] ?? env.studio.sourceMode ?? 'auto').trim();
  return ['auto', 'studio', 'local'].includes(m) ? m : 'auto';
}

// ── State, per value ─────────────────────────────────────────────────────────

/** feature → { source, reason, since, servedAt, lastStudioAt, shadow, alerted } */
const state = new Map();
const stateOf = (feature) => {
  if (!state.has(feature)) state.set(feature, { source: null, reason: null, since: null, servedAt: null, lastStudioAt: null, shadow: null, alerted: false });
  return state.get(feature);
};

export function note(feature, source, reason, studioAt = null) {
  const s = stateOf(feature);
  const at = new Date(nowMs()).toISOString();
  if (studioAt) s.lastStudioAt = studioAt;
  s.servedAt = at;
  if (s.source !== source || s.reason !== reason) {
    s.source = source; s.reason = reason; s.since = at;
    emitTo(room.consoleFleet, 'analytics:source', { feature, source, reason, at });
    logger.info({ feature, source, reason }, '[analytics] source changed');
  }
}

const ageSec = (r) => (nowMs() - new Date(r.computedAt).getTime()) / 1000;

/**
 * Studio's result for a value if it may be served now, else why not.
 * @returns {Promise<{ result: object|null, reason: string|null }>}
 */
async function studioResult(feature, accept) {
  const f = FEATURES[feature];
  const r = await latestOne(f.type, f.key).catch(() => null);
  if (!r) return { result: null, reason: 'no-studio-result' };
  if (modeOf(feature) === 'studio') return { result: r, reason: null };
  if (r.stale || ageSec(r) > f.freshSec) return { result: null, reason: 'studio-stale', studioAt: r.computedAt };
  if (accept && !accept(r.payload)) return { result: null, reason: 'studio-other-period', studioAt: r.computedAt };
  return { result: r, reason: null };
}

const provenanceOf = (feature, r) => ({
  source: 'studio', name: r.source?.name ?? FEATURES[feature].studio, computedAt: r.computedAt, via: r.via,
});

/**
 * The value, from Studio when it can be, else from `local()`.
 *
 * @param {string} feature            a FEATURES key
 * @param {object} o
 * @param {() => Promise<any>} o.local          ERSS's own calculation
 * @param {(payload) => any} [o.fromStudio]     Studio's payload → the value's shape (default: as is)
 * @param {(payload) => boolean} [o.accept]     is Studio's result about the right period?
 * @param {boolean} [o.scoped]                  a zone-scoped view — always ERSS
 * @returns {Promise<{ value: any, provenance: object }>}
 */
export async function resolve(feature, { local, fromStudio = (p) => p, accept, scoped = false }) {
  const mode = modeOf(feature);
  let reason = mode === 'local' ? 'local-mode' : scoped ? 'scoped-view' : null;
  let studioAt = null;
  if (!reason) {
    const s = await studioResult(feature, accept);
    if (s.result) {
      note(feature, 'studio', null, s.result.computedAt);
      const value = fromStudio(s.result.payload);
      shadow(feature, value, local);
      return { value, provenance: provenanceOf(feature, s.result) };
    }
    reason = s.reason; studioAt = s.studioAt ?? null;
  }
  const value = await local();
  // A scoped view says nothing about Studio's health: don't let it flip the status bar.
  if (reason !== 'scoped-view') note(feature, 'erss', reason);
  return { value, provenance: { source: 'erss', reason, studioAt } };
}

/**
 * For values ERSS computes on a timer and stores (the demand forecast, the advisories):
 * should this run be skipped because Studio's result is fresh? Records the answer.
 * @returns {Promise<{ useStudio: boolean, reason: string|null, provenance: object }>}
 */
export async function gate(feature) {
  const mode = modeOf(feature);
  if (mode === 'local') { note(feature, 'erss', 'local-mode'); return { useStudio: false, reason: 'local-mode', provenance: { source: 'erss', reason: 'local-mode' } }; }
  const s = await studioResult(feature);
  if (s.result) {
    note(feature, 'studio', null, s.result.computedAt);
    return { useStudio: true, reason: null, provenance: provenanceOf(feature, s.result) };
  }
  note(feature, 'erss', s.reason);
  return { useStudio: false, reason: s.reason, provenance: { source: 'erss', reason: s.reason, studioAt: s.studioAt ?? null } };
}

/** Who computed a stored value last, without deciding anything. */
export function provenance(feature) {
  const s = stateOf(feature);
  if (s.source === 'studio') return { source: 'studio', name: FEATURES[feature].studio, computedAt: s.lastStudioAt };
  return { source: 'erss', reason: s.reason ?? 'not-yet-run' };
}

// ── The shadow check ─────────────────────────────────────────────────────────

function shadow(feature, studioValue, local) {
  const f = FEATURES[feature];
  const s = stateOf(feature);
  if (!f.compare || !local) return;
  if (s.shadow && nowMs() - new Date(s.shadow.at).getTime() < (f.shadowSec ?? 300) * 1000) return;
  s.shadow = { at: new Date(nowMs()).toISOString(), pending: true };
  local().then((erss) => {
    const diffs = {};
    let agree = true;
    for (const [k, tol] of Object.entries(f.compare)) {
      const a = studioValue?.[k], b = erss?.[k];
      if (a == null && b == null) continue;
      const d = a == null || b == null ? null : a - b;
      const limit = Math.max(tol.abs ?? 0, (tol.rel ?? 0) * Math.abs(b ?? 0));
      const ok = d != null && Math.abs(d) <= limit;
      if (!ok) agree = false;
      diffs[k] = { studio: a ?? null, erss: b ?? null, diff: d, ok };
    }
    s.shadow = { at: new Date(nowMs()).toISOString(), agree, diffs };
    if (!agree) logger.warn({ feature, diffs }, '[analytics] Studio and ERSS disagree');
  }).catch((err) => { s.shadow = { at: new Date(nowMs()).toISOString(), error: err.message }; });
}

// ── Status and alerts ────────────────────────────────────────────────────────

export function status() {
  const features = Object.fromEntries(Object.entries(FEATURES).map(([k, f]) => {
    const s = stateOf(k);
    return [k, {
      label: f.label, studio: f.studio, mode: modeOf(k), freshSec: f.freshSec,
      source: s.source, reason: s.reason, since: s.since, servedAt: s.servedAt, lastStudioAt: s.lastStudioAt,
      shadow: s.shadow,
    }];
  }));
  const served = Object.values(features).filter((f) => f.source);
  const onStudio = served.filter((f) => f.source === 'studio').length;
  const fellBack = served.filter((f) => f.source === 'erss' && f.reason !== 'local-mode').length;
  return {
    overall: !served.length ? 'unknown' : fellBack === 0 && onStudio > 0 ? 'studio' : onStudio === 0 ? 'erss' : 'mixed',
    onStudio, fellBack, features,
  };
}

/** Ten minutes on the fallback after Studio had been serving → one alert; one more when back. */
function watch() {
  for (const [feature, f] of Object.entries(FEATURES)) {
    const s = stateOf(feature);
    const degraded = s.source === 'erss' && ['studio-stale', 'no-studio-result', 'studio-other-period', 'studio-slow', 'studio-not-running'].includes(s.reason) && s.lastStudioAt;
    if (degraded && !s.alerted && nowMs() - new Date(s.since).getTime() > 10 * MIN) {
      s.alerted = true;
      raise({
        key: `analytics-fallback:${feature}`, cooldownMs: 60 * MIN, level: 'warning', category: 'analytics', popup: false,
        title: `${f.label}: Astrikos Studio's results are out of date — ERSS is computing them itself`,
        body: `Last result from Studio (${f.studio}) at ${new Date(s.lastStudioAt).toLocaleTimeString('en-GB', { timeZone: 'Asia/Dubai', hour: '2-digit', minute: '2-digit' })} GST. The console switches back as soon as a fresh one arrives.`,
      });
    }
    if (s.alerted && s.source === 'studio') {
      s.alerted = false;
      raise({
        key: `analytics-back:${feature}`, cooldownMs: 0, level: 'info', category: 'analytics', popup: false,
        title: `${f.label}: back on Astrikos Studio`,
      });
    }
  }
}

/** Boot: a fresh Studio result is announced at once; the watch runs every minute. */
export function startAnalyticsSource() {
  // A fresh result puts its value back on Studio at once, not at the next ask or timer run.
  studioEvents.on('result', ({ type, key, computedAt }) => {
    const hit = Object.entries(FEATURES).find(([, f]) => f.type === type && f.key === key);
    if (hit && modeOf(hit[0]) !== 'local') note(hit[0], 'studio', null, computedAt);
  });
  setInterval(watch, MIN).unref?.();
}
