/**
 * Call centre (Concept Note §04, UP-112's Call-Centre Dashboard, in DCAS terms): 998
 * volume by hour against tomorrow's forecast profile, where the calls come from, how they
 * resolved, and the top complaints.
 *
 * The hourly forecast is the one prediction a control room actually rosters against, so it
 * is the headline here: a 24-step-seasonal fit over the day × hour history, with the band,
 * and the predicted peak hour called out as a number.
 */

import { Clock, Filter, PhoneOff, Smartphone } from 'lucide-react';
import { api } from '../../../lib/api';
import { t } from '../../../lib/i18n';
import { Card, ErrorState, Skeleton, EmptyState, AdvisoryStrip, type Finding } from '../../../shared/ui';
import { BarList, LineChart, StatTile, ForecastNote, FilterNote, PredictionLegend } from '../../../shared/charts';
import { buildTrend, shortDay } from '../../../shared/charts/series';
import { FilterBar } from '../../../shared/filters/FilterBar';
import { toggleValue, pickHour } from '../../../shared/filters/actions';
import { useFilters, filterKey, toQuery, windowDays, horizonHours } from '../../../lib/filters';
import { count, decimal1, duration, pct, SOURCE_LABEL, durationUnit } from '../../../lib/format';
import type { CallCentreResult } from '../../../lib/types';
import { useInsight } from './useInsight';
import { SourceLine } from '../../../shared/source/SourceLine';
import { SourceTag } from '../../../shared/source/SourceTag';
import { CallLogCard } from './CallLogCard';

const CLASS_LABEL: Record<string, string> = {
  transported: 'outcome.transported', treated_on_scene: 'asg.state.resolved_on_scene', refused_care: 'outcome.refused',
  non_actionable: 'insights.callcentre.class.nonActionable', non_emergency: 'kind.non_emergency',
  in_progress: 'detection.inProgress',
};
/** The complaints list is chief-complaint free text, falling back to the kind key when a
 *  call has none recorded — translate only the latter, so free text never round-trips
 *  through the i18n dictionary (and never spams its dev-mode "missing key" warning). */
const complaintLabel = (c: string) => (/^[a-z_]+$/.test(c) ? t(`kind.${c}`) : c);

/** Findings over the intake payload the page already holds. */
function callCentreFindings(r: CallCentreResult): Finding[] {
  const out: Finding[] = [];
  const total = r.totals.calls || 1;

  // App vs voice decides how much address interrogation a call-taker has to do.
  const app = r.sources.find((s) => s.source === 'app_sos')?.calls ?? 0;
  const appShare = (app / total) * 100;
  if (r.sources.length > 1) {
    out.push({
      id: 'channel-mix',
      tone: appShare < 20 ? 'warning' : 'success',
      icon: Smartphone,
      headline: t('insights.callcentre.f.appShare', { pct: Math.round(appShare) }),
      detail: t('insights.callcentre.f.appShareDetail'),
    });
  }

  // Work that consumed a call-taker and a queue slot but produced no patient.
  // Under 1% the share rounds to "0%", which then contradicts the count beneath it — say
  // the count instead.
  const dead = r.classes.find((c) => c.bucket === 'non_actionable')?.calls ?? 0;
  const deadPct = (dead / total) * 100;
  if (dead > 0) {
    out.push({
      id: 'non-actionable',
      tone: deadPct >= 10 ? 'warning' : deadPct < 1 ? 'success' : 'info',
      icon: PhoneOff,
      headline: deadPct < 1
        ? t('insights.callcentre.f.deadFew', { n: count(dead), total: count(total) })
        : t('insights.callcentre.f.deadPct', { pct: pct(deadPct) }),
      detail: deadPct < 1
        ? t('insights.callcentre.f.deadFewDetail')
        : t('insights.callcentre.f.deadDetail', { n: count(dead) }),
    });
  }

  // The handling tail, not the median — the median hides the calls that hurt.
  if (r.totals.callHandlingP90Sec != null && r.totals.callHandlingP50Sec != null) {
    const tail = r.totals.callHandlingP90Sec - r.totals.callHandlingP50Sec;
    out.push({
      id: 'handling-tail',
      tone: r.totals.callHandlingP90Sec > 180 ? 'warning' : 'info',
      icon: Clock,
      headline: t('insights.callcentre.f.tail', { time: duration(r.totals.callHandlingP90Sec) }),
      detail: t('insights.callcentre.f.tailDetail', { time: duration(tail) }),
    });
  }

  const peak = [...r.hourly].sort((a, b) => b.calls - a.calls)[0];
  if (peak) {
    out.push({
      id: 'intake-peak',
      tone: 'info',
      icon: Filter,
      headline: t('insights.callcentre.f.peak', { hour: String(peak.hour).padStart(2, '0'), n: count(peak.calls) }),
      detail: t('insights.callcentre.f.peakDetail', { n: count(peak.urgent) }),
    });
  }

  return out;
}

export function CallCentreTab() {
  const f = useFilters();
  const q = toQuery(f);
  const result = useInsight(`callcentre:${filterKey(f)}`, () =>
    api.insights.callCentre({ days: windowDays(f), ahead: horizonHours(f) || 24 }, q));
  const r = result.data;

  return (
    <div className={`insights__callcentre${result.stale ? ' is-stale' : ''}`}>
      <p className="pillar__sub">{t('insights.callcentre.sub')}</p>
      {/* Every call the AI call-taker answered — live, and kept after Restart PoC. */}
      <CallLogCard />
      <FilterBar />
      {r && <SourceLine items={[r.provenance]} />}

      {result.loading && <Skeleton height={300} />}
      {result.error && <ErrorState body={result.error} />}

      {r && (() => {
        // The hourly profile: measured across the whole window against the same hours
        // forecast for tomorrow. Two series on one axis, because "is tomorrow's 19:00
        // going to be worse than the 19:00s we have seen" is the actual question.
        // Per day on both sides: the measured profile averaged over the window, against
        // the same hours forecast for tomorrow.
        const hourly = [
          { name: t('insights.callcentre.allCalls'), points: r.hourly.map((h) => ({ x: h.hour, y: h.callsPerDay })) },
          { name: 'P1/P2', points: r.hourly.map((h) => ({ x: h.hour, y: h.urgentPerDay })), tone: 'var(--app-danger)' },
        ];
        if (f.predict) {
          const pred = r.hourly.filter((h) => h.predictedCalls != null);
          if (pred.length) {
            hourly.push({
              name: t('insights.callcentre.tomorrow'),
              tone: 'var(--series-3)',
              dashed: true,
              points: pred.map((h) => ({ x: h.hour, y: h.predictedCalls })),
              band: f.interval
                ? pred.map((h) => ({ x: h.hour, lower: h.lower80 ?? h.predictedCalls!, upper: h.upper80 ?? h.predictedCalls! }))
                : undefined,
            } as typeof hourly[number]);
          }
        }

        const dayTrend = buildTrend([{
          name: t('kpi.calls'), actual: r.daily,
          forecast: f.predict ? r.forecastDaily : undefined,
          labelKey: 'day', valueKey: 'calls', interval: f.interval,
        }]);

        return (
          <>
            <div className="insights__kpirow">
              <Card><StatTile label={t('insights.callcentre.total')} value={count(r.totals.calls)} unit={t('insights.common.calls')} sub={t('insights.common.callsADay', { n: count(r.totals.perDay) })}
                spark={r.daily.map((x) => x.calls)}
                sparkForecast={f.predict ? r.forecastDaily.map((x) => x.calls) : undefined}
                predicted={f.predict && r.forecastDaily[0] ? t('insights.common.nCalls', { n: count(r.forecastDaily[0].calls) }) : undefined}
                predictedLabel={t('insights.callcentre.fullDay')} /></Card>
              <Card><StatTile label={t('insights.callcentre.dispatched')} value={count(r.totals.dispatched)} unit={t('insights.common.calls')}
                sub={r.totals.untriaged ? t('insights.callcentre.untriaged', { n: r.totals.untriaged }) : undefined} /></Card>
              <Card><StatTile label={t('insights.callcentre.handlingP50')} value={duration(r.totals.callHandlingP50Sec)} unit={durationUnit(r.totals.callHandlingP50Sec)} /></Card>
              <Card><StatTile label={t('insights.callcentre.peakHour')}
                value={r.predictedPeakHour ? `${String(r.predictedPeakHour.hour).padStart(2, '0')}:00` : '—'} unit={r.predictedPeakHour ? 'GST' : undefined}
                sub={r.predictedPeakHour ? t('insights.callcentre.peakSub', { n: r.predictedPeakHour.calls }) : undefined}
                predictedLabel={t('chart.tomorrow')} /></Card>
            </div>

            <AdvisoryStrip findings={callCentreFindings(r)} note={t('insights.callcentre.note')} />

            <Card title={t('insights.callcentre.hourly')} subtitle={t('insights.callcentre.hourlySub')}
                  actions={<PredictionLegend interval={f.predict ? f.interval : 0} />}>
              <LineChart series={hourly} xLabels={(x) => `${String(x).padStart(2, '0')}:00`} xTickEvery={2}
                         yFormat={(v) => decimal1(v)}
                         onSelectX={(hour) => pickHour(f, hour)} />
              <FilterNote filters={r.filters} />
              <ForecastNote meta={r.forecastMeta} horizon={r.forecastHourly.length} unit={t('insights.callcentre.hours')}  show={f.predict} />
              <p className="pillar__footnote">{t('insights.callcentre.clickHour')}</p>
            </Card>

            <Card title={t('insights.callcentre.daily')}
                  subtitle={r.partialDay
                    ? t('insights.callcentre.dailyPartial', { days: r.window.days, n: count(r.partialDay.calls) })
                    : t('insights.callcentre.dailySub', { days: r.window.days })}>
              <LineChart series={dayTrend.series} height={140} xLabels={(x) => shortDay(dayTrend.labels[x] ?? '')}
                         forecastFromX={f.predict ? dayTrend.forecastFromX : null} />
              <ForecastNote meta={{ ...r.forecastMeta.daily, caveats: [] }} horizon={r.forecastDaily.length} unit={t('insights.overview.days')}  show={f.predict} />
            </Card>

            <div className="pillar__grid">
              <Card title={t('insights.callcentre.sources')} subtitle={t('chart.clickToFilter')} actions={<SourceTag p={r.provenance} compact />}>
                <BarList items={r.sources.map((s) => ({ key: s.source, label: SOURCE_LABEL[s.source] ?? s.source, value: s.calls }))}
                         format={count} selected={f.source} onSelect={(v) => toggleValue(f, 'source', v)} />
              </Card>
              <Card title={t('insights.callcentre.classes')} subtitle={t('insights.callcentre.classesSub')} actions={<SourceTag p={r.provenance} compact />}>
                <BarList items={r.classes.map((c) => ({ label: CLASS_LABEL[c.bucket] ? t(CLASS_LABEL[c.bucket]) : c.bucket, value: c.calls }))}
                         format={count} tone="var(--series-3)" />
              </Card>
              <Card title={t('insights.callcentre.complaints')} subtitle={t('chart.clickToFilter')} className="pillar__span2" actions={<SourceTag p={r.provenance} compact />}>
                {r.complaints.length ? (
                  <BarList items={r.complaints.map((c) => ({
                    key: c.complaint, label: complaintLabel(c.complaint), value: c.calls,
                    detail: t('insights.callcentre.complaintDetail', { n: c.urgent }),
                  }))} format={count} tone="var(--series-5)"
                    selected={f.complaint} onSelect={(v) => toggleValue(f, 'complaint', v)} />
                ) : <EmptyState title={t('common.noData')} />}
              </Card>
            </div>
          </>
        );
      })()}
    </div>
  );
}
