/**
 * The advisory workspace — list, drill-down, act, measure, close, dismiss, and the
 * live-detector generate pass. docs/08 §4.
 */

import { pool, transaction } from '../lib/db.js';
import { nowIso, nowMs } from '../lib/clock.js';
import { audit } from '../lib/audit.js';
import { conflict, notFound } from '../lib/errors.js';
import * as repo from './../repos/advisories.js';
import { auditActor } from './actor.js';
import { poc } from '../config/poc.js';
import { logger } from '../lib/logger.js';
import {
  anomalyReport, equityReport, coverageReport, preemptReport,
} from './intelligence.js';
import { anomalyCandidate, equityCandidates, coverageGapCandidate, preemptShortfallCandidate } from '../engines/advisory.js';
import { gate } from './analyticsSource.js';
import { registerSink } from './studioBridge.js';
import * as alerts from './alerts.js';

/**
 * Detectors whose findings are about something the trial does not cover. The road-only
 * build (config/poc.js) has no floors, so a vertical-access finding — a lift, a lobby — is
 * not about anything on its map. Kept in the database, not listed.
 */
const outOfScopeDetectors = () => (poc.enabled && poc.roadOnly ? ['vertical-access-excess-v1'] : []);

export async function list(query) {
  return repo.listAdvisories(pool, { ...query, excludeDetectors: outOfScopeDetectors() });
}

export async function detail(ref) {
  const row = await repo.advisoryByRef(pool, ref);
  if (!row) throw notFound('Advisory');
  const actions = await repo.advisoryActions(pool, row.id);
  return { ...row, actions };
}

/** Re-runs the evidence for an already-open advisory — "Analyze" in the hub. */
export async function analyse(ref) {
  const row = await repo.advisoryByRef(pool, ref);
  if (!row) throw notFound('Advisory');
  if (row.state === 'open') {
    await repo.setAdvisoryState(pool, row.id, { state: 'analysing', action: 'analysed' }, null);
  }
  return detail(ref); // the evidence blob already carries the full engine result; nothing further to fetch in this pass
}

export async function act(ref, { agencyCode, ownerRef, action, slaHours }, actor) {
  const id = await repo.advisoryIdByRef(pool, ref);
  if (!id) throw notFound('Advisory');
  const at = nowIso();
  const slaDueAt = slaHours ? new Date(Date.now() + slaHours * 3_600_000).toISOString() : null;
  await repo.setAdvisoryState(pool, id, {
    state: 'acted', actedAt: at, slaDueAt, action: action || 'acted',
    payload: { agencyCode: agencyCode ?? null, ownerRef: ownerRef ?? null },
  }, actor.id);
  await audit({ action: 'advisory.act', entity: 'advisory', entityId: ref, actor: auditActor(actor), payload: { action, agencyCode, slaHours } });
  return detail(ref);
}

export async function measure(ref, value, actor) {
  const id = await repo.advisoryIdByRef(pool, ref);
  if (!id) throw notFound('Advisory');
  await repo.setAdvisoryState(pool, id, { state: 'verifying', measuredValue: value, action: 'measured', payload: { value } }, actor.id);
  await audit({ action: 'advisory.measure', entity: 'advisory', entityId: ref, actor: auditActor(actor), payload: { value } });
  return detail(ref);
}

export async function close(ref, actor) {
  const id = await repo.advisoryIdByRef(pool, ref);
  if (!id) throw notFound('Advisory');
  await repo.setAdvisoryState(pool, id, { state: 'closed', closedAt: nowIso(), action: 'closed' }, actor.id);
  await audit({ action: 'advisory.close', entity: 'advisory', entityId: ref, actor: auditActor(actor) });
  return detail(ref);
}

export async function dismiss(ref, reason, actor) {
  const id = await repo.advisoryIdByRef(pool, ref);
  if (!id) throw notFound('Advisory');
  const row = await repo.advisoryByRef(pool, ref);
  if (row.state === 'closed' || row.state === 'dismissed') throw conflict(`${ref} is already ${row.state}`);
  await repo.setAdvisoryState(pool, id, { state: 'dismissed', dismissReason: reason, action: 'dismissed', payload: { reason } }, actor.id);
  await audit({ action: 'advisory.dismiss', entity: 'advisory', entityId: ref, actor: auditActor(actor), payload: { reason } });
  return detail(ref);
}

/**
 * Run the live detectors and upsert whatever clears the bar. docs/08 §4.3 dedupes
 * against any already-OPEN advisory with the same detector+zone, so calling this
 * repeatedly (a poll, a button, a cron) never floods the hub.
 *
 * `only` limits the run to some detectors: the loop below passes the ones Astrikos Studio
 * is not covering right now, so ERSS fills exactly the gap. Absent = all four.
 */
export async function generate({ only = null } = {}) {
  const want = (d) => !only || only.includes(d);
  const [anomaly, equity, coverage, preempt] = await Promise.all([
    want('anomaly') ? anomalyReport({ hours: 168 }) : null,
    want('equity') ? equityReport() : null,
    want('coverage') ? coverageReport() : null,
    want('preempt') ? preemptReport() : null,
  ]);

  const candidates = [
    ...(anomaly?.zones ?? []).map((z) => anomalyCandidate(z.result)).filter(Boolean),
    ...(equity ? equityCandidates(equity) : []),
    coverage && coverageGapCandidate(coverage),
    preempt && preemptShortfallCandidate(preempt),
  ].filter(Boolean);
  const { fresh: _fresh, ...filed } = await fileCandidates(candidates);
  return { ...filed, detectors: only ?? ['anomaly', 'equity', 'coverage', 'preempt'] };
}

/**
 * Upsert findings into the hub, ERSS's or Studio's alike. docs/08 §4.3: one open advisory
 * per detector + zone, so a repeat refreshes it rather than adding another.
 */
async function fileCandidates(candidates, { engineVersion } = {}) {
  let created = 0, updated = 0;
  const fresh = [];
  await transaction(async (client) => {
    for (const c of candidates) {
      // A ref is only spent on a genuinely new finding — reserving one for a candidate
      // that turns out to just refresh an existing open advisory would burn numbers
      // for no reason.
      const open = await client.query(
        `SELECT id FROM advisories WHERE dedupe_key = $1 AND state NOT IN ('closed','dismissed')`,
        [c.dedupeKey],
      );
      const ref = open.rows[0] ? null : await repo.nextAdvisoryRef(client, nowMs());
      const { created: wasCreated, ref: filedRef } = await repo.upsertAdvisory(client, c, { ref, ...(engineVersion ? { engineVersion } : {}) });
      if (wasCreated) { created++; fresh.push({ ref: filedRef, candidate: c }); } else updated++;
    }
  });
  return { created, updated, evaluated: candidates.length, fresh };
}

/**
 * A new facility advisory (the command centre's power and comms, a station's UPS) is something
 * the duty officer must see now, not when they next open the hub: it rings the alert centre.
 * Only a genuinely new advisory rings; a refresh of an open one stays quiet.
 */
const FACILITY_LEVEL = { emergency: 'critical', alert: 'warning', warning: 'warning', info: 'info' };
function ringFacility(fresh) {
  for (const { ref, candidate: c } of fresh) {
    if (c.category !== 'facility') continue;
    alerts.raise({
      key: `facility:${c.dedupeKey}`,
      level: FACILITY_LEVEL[c.severity] ?? 'warning',
      category: 'facility',
      title: c.title,
      body: c.recommendedAction ?? c.body ?? null,
      actions: [{ kind: 'open_advisories', label: 'Open AI advisories', payload: { advisoryRef: ref } }],
      speech: c.title.split(' — ')[0],
    });
  }
}

// ── Astrikos Studio's findings ───────────────────────────────────────────────

/**
 * Studio's "ERSS · Advisories" flow runs the detectors and sends its findings as one result,
 * type 'advisory', key 'erss:advisories', payload { candidates: [...] } — each candidate in
 * engines/advisory.js's shape, with zoneRefs where ERSS's carry zoneIds. Filed like ERSS's,
 * marked engine_version 'studio-…'; the result itself is kept as the freshness marker.
 */
async function acceptStudioAdvisories(e) {
  const list = Array.isArray(e.payload?.candidates) ? e.payload.candidates : [];
  const refs = [...new Set(list.flatMap((c) => c.zoneRefs ?? []))];
  const ids = refs.length
    ? new Map((await pool.query('SELECT ref, id FROM zones WHERE ref = ANY($1)', [refs])).rows.map((r) => [r.ref, r.id]))
    : new Map();
  const candidates = list
    .filter((c) => c && c.detector && c.dedupeKey && c.title && c.severity && c.category)
    .map((c) => ({
      ...c,
      zoneIds: (c.zoneRefs ?? []).map((r) => ids.get(r)).filter(Boolean),
      evidence: { ...(c.evidence ?? {}), computedBy: 'Astrikos Studio', flow: e.source?.name ?? 'ERSS · Advisories', computedAt: e.computed_at },
    }));
  const { fresh, ...r } = await fileCandidates(candidates, { engineVersion: `studio-${e.payload?.engineVersion ?? '1.0.0'}` });
  logger.info({ ...r, from: 'studio' }, '[advisories] Studio findings filed');
  ringFacility(fresh);
  return { store: true };
}
registerSink((e) => e.type === 'advisory' && e.key === 'erss:advisories', acceptStudioAdvisories);

/**
 * ERSS's rules in Studio's rules engine (ops/studio/build-erss-rules.mjs), as ERSS detectors.
 * The demand-anomaly rule runs ERSS's own method, so it keeps ERSS's detector key and dedupe
 * key: Studio's finding refreshes the same advisory ERSS would have raised, never a second one.
 */
export const STUDIO_RULES = {
  'R-ERSS-DEM-001': { detector: 'ewma-robust-z-v1', category: 'anomaly', agencyCode: 'DCAS', local: 'anomaly' },
  'R-ERSS-RESP-001': { detector: 'response-breach-v1', category: 'response_time', agencyCode: 'DCAS' },
  'R-ERSS-TGT-001': { detector: 'within-target-drop-v1', category: 'response_time', agencyCode: 'DCAS' },
  'R-ERSS-ED-001': { detector: 'hospital-load-v1', category: 'hospital', agencyCode: 'DHA' },
  // Station equipment: the virtual device lab's UPS (ops/virtual-devices), polled by Studio.
  'R-ERSS-UPS-BATT-001': { detector: 'station-ups-on-battery-v1', category: 'facility', agencyCode: 'DCAS' },
  'R-ERSS-UPS-LOW-001': { detector: 'station-ups-battery-low-v1', category: 'facility', agencyCode: 'DCAS' },
  'R-ERSS-UPS-TEMP-001': { detector: 'station-ups-overheat-v1', category: 'facility', agencyCode: 'DCAS' },
  // Command centre power and comms circuit (generator → LT panel → comms UPS → 112 gateway, TETRA).
  'R-ERSS-CC-MAINS-001': { detector: 'cc-utility-lost-v1', category: 'facility', agencyCode: 'DCAS' },
  'R-ERSS-CC-GEN-001': { detector: 'cc-generator-shutdown-v1', category: 'facility', agencyCode: 'DCAS' },
  'R-ERSS-CC-GENTEMP-001': { detector: 'cc-generator-overheat-v1', category: 'facility', agencyCode: 'DCAS' },
  'R-ERSS-CC-GENFUEL-001': { detector: 'cc-generator-fuel-low-v1', category: 'facility', agencyCode: 'DCAS' },
  'R-ERSS-CC-UPSBATT-001': { detector: 'cc-ups-on-battery-v1', category: 'facility', agencyCode: 'DCAS' },
  'R-ERSS-CC-UPSLOW-001': { detector: 'cc-ups-runtime-low-v1', category: 'facility', agencyCode: 'DCAS' },
  'R-ERSS-CC-UPSOFF-001': { detector: 'cc-ups-output-off-v1', category: 'facility', agencyCode: 'DCAS' },
  'R-ERSS-CC-112-001': { detector: 'cc-112-trunk-down-v1', category: 'facility', agencyCode: 'DCAS' },
  'R-ERSS-CC-RADIO-001': { detector: 'cc-radio-site-fallback-v1', category: 'facility', agencyCode: 'DCAS' },
};
const STUDIO_SEVERITY = { critical: 'emergency', high: 'alert', moderate: 'warning', low: 'info', normal: 'info' };
const placeName = (name) => String(name ?? '').replace(/\s*\([^()]*\)\s*$/, '');

/** One Studio rule finding → an advisory candidate (engines/advisory.js's shape, by zone ref). */
export function studioRuleCandidate(f, computedAt) {
  const rule = STUDIO_RULES[f.ruleId];
  if (!rule || !f.asset?.ref) return null;
  const ev = f.evidence ?? {};
  const severity = f.ruleId === 'R-ERSS-DEM-001' && ev.magnitude
    ? ev.magnitude
    : STUDIO_SEVERITY[f.severity] ?? 'warning';
  const isZone = f.asset.ref.startsWith('Z-');
  return {
    severity,
    category: rule.category,
    detector: rule.detector,
    title: `${f.advisory?.title ?? f.ruleName} — ${placeName(f.asset.name)}`,
    body: f.insightText ?? `${f.ruleName}: ${placeName(f.asset.name)}.`,
    evidence: {
      method: `astrikos-studio-rule:${f.ruleId}`,
      window: { from: ev.first_breach ?? f.firstSeenAt, to: ev.last_breach ?? f.lastSeenAt },
      inputs: [{ source: `Astrikos Studio · ${f.usecase}`, rows: ev.total ?? 0, asOf: computedAt }],
      factors: [{
        name: f.ruleName, contribution: (f.breachPct ?? ev.breach_pct ?? 0) / 100, direction: ev.operator === '<' ? 'down' : 'up',
        detail: f.insightText ?? null,
      }],
      confidence: null,
      studio: {
        ruleId: f.ruleId, usecase: f.usecase, asset: f.asset, firstSeenAt: f.firstSeenAt, lastSeenAt: f.lastSeenAt,
        occurrences: f.occurrences, peak: f.peak, last: f.last, breachPct: f.breachPct, metrics: ev,
      },
    },
    zoneRefs: isZone ? [f.asset.ref] : [],
    recommendedAction: f.advisory?.recommendation ?? null,
    agencyCode: rule.agencyCode,
    baselineValue: ev.avg ?? ev.median ?? f.last ?? null,
    targetValue: ev.threshold ?? null,
    dedupeKey: `${rule.detector}:${f.asset.ref}`,
  };
}

async function acceptStudioRules(e) {
  const candidates = (e.payload?.findings ?? []).map((f) => studioRuleCandidate(f, e.computed_at)).filter(Boolean);
  return acceptStudioAdvisories({
    ...e,
    payload: { candidates, engineVersion: 'rules-1.0.0' },
    source: { ...(e.source ?? {}), name: 'ERSS · Studio rules' },
  });
}
registerSink((e) => e.type === 'advisory' && e.key === 'erss:rules', acceptStudioRules);

/** The detectors re-run on their own: at start-up and every 15 minutes, so the hub carries
 *  today's findings rather than whatever was found the last time someone pressed the button.
 *  While Studio's findings are fresh the run here is skipped (services/analyticsSource.js). */
export function startAdvisoryLoop(after = Promise.resolve()) {
  const run = async () => {
    try {
      // Equity, coverage and pre-empt come from Studio's ERSS · Advisories flow; the anomaly
      // from Studio's rules engine. ERSS runs only what Studio is not supplying now.
      const [flow, rules] = await Promise.all([gate('advisories'), gate('advisories.rules')]);
      const only = [
        ...(rules.useStudio ? [] : ['anomaly']),
        ...(flow.useStudio ? [] : ['equity', 'coverage', 'preempt']),
      ];
      if (!only.length) return;
      logger.info({ ...(await generate({ only })), because: { flow: flow.reason, rules: rules.reason } }, '[advisories] detectors run by ERSS');
    } catch (err) {
      logger.warn({ err: err.message }, '[advisories] detector run failed');
    }
  };
  void after.catch(() => {}).then(run);
  const timer = setInterval(run, 15 * 60_000);
  timer.unref?.();
}
