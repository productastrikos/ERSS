/**
 * Astrikos Studio — what Studio's analytics and models produced for ERSS.
 *
 * Nothing on this page is computed in ERSS. Studio trains the models, runs the KPIs and scores
 * the data; the Studio bridge (server/services/studioBridge.js) brings each result back and
 * this page shows it, always with where it came from: "Astrikos Studio · <model> · <time>".
 *
 *   MODELS     the ERSS models in Studio and how well each scored when it was trained.
 *   FORECAST   Studio's demand-forecast model asked for the next 14 days, beside the last 4 weeks.
 *   SURGES     Studio's surge model scoring each hour of the past week.
 *   KPIs       the ERSS KPIs in Studio's KPI Manager and their latest values.
 *
 * Refreshed when Studio sends a result (`studio:result`) and every minute.
 */

import { useEffect, useMemo, useState } from 'react';
import { BrainCircuit, CloudOff, RefreshCw } from 'lucide-react';
import { api } from '../../../lib/api';
import { t, dateLocale } from '../../../lib/i18n';
import { onSocket } from '../../../lib/socket';
import { useCan } from '../../../lib/stores/session';
import { count, decimal1, relative } from '../../../lib/format';
import type {
  StudioAiResponse, StudioForecast, StudioKpi, StudioModel, StudioResult, StudioSurge, StudioSurgeHour,
} from '../../../lib/types';
import { LineChart, StatTile } from '../../../shared/charts';
import { shortDay } from '../../../shared/charts/series';
import { Button, Card, Chip, EmptyState, ErrorState, Skeleton } from '../../../shared/ui';
import './studio.scss';

const GST = 'Asia/Dubai';
const stamp = (iso: string) => new Intl.DateTimeFormat(dateLocale(), {
  timeZone: GST, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false,
}).format(new Date(iso));

function useStudio() {
  const [data, setData] = useState<StudioAiResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = () => api.studioAi().then((d) => { setData(d); setError(null); }).catch((e) => setError((e as Error).message));
  useEffect(() => {
    void load();
    const every = setInterval(load, 60_000);
    const off = onSocket('studio:result', () => void load());
    return () => { clearInterval(every); off(); };
  }, []);
  return { data, error, reload: load };
}

/** "Astrikos Studio · <what> · <when>" — every result on this page carries one. */
function Provenance({ r }: { r: StudioResult<unknown> }) {
  return (
    <div className={`studio__prov${r.stale ? ' is-stale' : ''}`}>
      <BrainCircuit aria-hidden />
      <span>{t('studio.provenance', { name: r.source.name ?? r.key, time: stamp(r.computedAt) })}</span>
      {r.stale && <Chip tone="warning">{t('studio.stale')}</Chip>}
    </div>
  );
}

// ── Models ──────────────────────────────────────────────────────────────────

const METRIC_LABEL: Record<string, string> = {
  R2: 'R²', MAE: 'MAE', RMSE: 'RMSE', MAPE: 'MAPE', accuracy: 'studio.metric.accuracy', f1_score: 'F1',
  precision: 'studio.metric.precision', recall: 'studio.metric.recall', anomaly_percentage: 'studio.metric.flagged',
};
const METRIC_ORDER = ['R2', 'MAE', 'RMSE', 'MAPE', 'accuracy', 'f1_score', 'precision', 'recall', 'anomaly_percentage'];
const metricText = (k: string, v: number, task: string) => {
  if (k === 'MAPE' || k === 'anomaly_percentage') return `${decimal1(v)}%`;
  if (['accuracy', 'f1_score', 'precision', 'recall'].includes(k)) return `${decimal1(v * 100)}%`;
  if (k === 'R2') return v.toFixed(3);
  return task === 'regression' ? `${Math.round(v)} s` : decimal1(v);
};
const TASK_LABEL: Record<string, string> = {
  regression: 'studio.task.regression', classification: 'studio.task.classification',
  forecasting: 'studio.task.forecasting', anomaly: 'studio.task.anomaly',
};

function ModelCards({ models }: { models: StudioResult<StudioModel>[] }) {
  if (!models.length) return <EmptyState title={t('studio.models.none')} body={t('studio.waiting')} />;
  return (
    <div className="studio__models">
      {models.map((r) => {
        const m = r.payload;
        const metrics = METRIC_ORDER.filter((k) => typeof m.metrics[k] === 'number');
        return (
          <div className="studio__model" key={r.key}>
            <div className="studio__model-head">
              <strong>{m.execution.replace(/^ERSS · /, '')}</strong>
              <Chip>{t(TASK_LABEL[m.task] ?? m.task)} · {m.algorithm}</Chip>
            </div>
            <div className="studio__model-sub">
              {m.target && <span>{t('studio.models.predicts', { target: m.target })}</span>}
              {m.rows != null && <span>{t('studio.models.rows', { n: count(m.rows) })}</span>}
              {m.features != null && <span>{t('studio.models.features', { n: m.features })}</span>}
            </div>
            <dl className="studio__metrics">
              {metrics.map((k) => (
                <div key={k}><dt>{METRIC_LABEL[k].startsWith('studio.') ? t(METRIC_LABEL[k]) : METRIC_LABEL[k]}</dt><dd>{metricText(k, m.metrics[k], m.task)}</dd></div>
              ))}
            </dl>
            <div className="studio__model-foot">{t('studio.models.trained', { time: stamp(r.computedAt) })}</div>
          </div>
        );
      })}
    </div>
  );
}

// ── Forecast ────────────────────────────────────────────────────────────────

function ForecastCard({ r }: { r: StudioResult<StudioForecast> }) {
  const f = r.payload;
  const labels = [...f.actual.map((d) => d.date), ...f.days.map((d) => d.date)];
  const firstForecast = f.actual.length;
  const series = [
    { name: t('chart.measured'), points: f.actual.map((d, i) => ({ x: i, y: d.calls })) },
    {
      name: t('chart.forecast'), dashed: true,
      points: [
        ...(f.actual.length ? [{ x: firstForecast - 1, y: f.actual.at(-1)!.calls }] : []),
        ...f.days.map((d, i) => ({ x: firstForecast + i, y: d.calls })),
      ],
    },
  ];
  const usual = f.actual.length ? Math.round(f.actual.reduce((a, d) => a + d.calls, 0) / f.actual.length) : null;
  return (
    <Card title={t('studio.forecast.title')} subtitle={t('studio.forecast.sub', { days: f.horizonDays })}>
      <div className="pillar__kpirow">
        <StatTile label={t('studio.forecast.today')} value={count(f.days[0]?.calls)} unit={t('studio.callsUnit')} />
        <StatTile label={t('studio.forecast.next7')} value={count(f.next7)} unit={t('studio.callsUnit')} />
        <StatTile label={t('studio.forecast.usual')} value={count(usual)} unit={t('studio.perDay')} sub={t('studio.forecast.usualSub')} />
      </div>
      <LineChart series={series} height={180} xLabels={(x) => shortDay(labels[x] ?? '')} forecastFromX={firstForecast} />
      <Provenance r={r} />
    </Card>
  );
}

// ── Surges ──────────────────────────────────────────────────────────────────

function SurgeCard({ r }: { r: StudioResult<StudioSurge> }) {
  const s = r.payload;
  const flagged = useMemo(() => [...s.hours].filter((h) => h.unusual).reverse(), [s.hours]);
  const series = [
    { name: t('studio.surge.calls'), points: s.hours.map((h, i) => ({ x: i, y: h.calls })) },
    { name: t('studio.surge.typical'), dashed: true, points: s.hours.map((h, i) => ({ x: i, y: h.typical ?? 0 })) },
  ];
  const label = (x: number) => { const h = s.hours[x]; return h && h.local.endsWith('00:00') ? shortDay(h.local.slice(0, 10)) : ''; };
  const kindText = (h: StudioSurgeHour) => (h.kind === 'surge' ? t('studio.surge.surge') : t('studio.surge.lull'));
  return (
    <Card title={t('studio.surge.title')} subtitle={t('studio.surge.sub')}>
      <div className="pillar__kpirow">
        <StatTile label={t('studio.surge.surges')} value={count(s.surges)} unit={t('studio.hoursUnit')} />
        <StatTile label={t('studio.surge.lulls')} value={count(s.lulls)} unit={t('studio.hoursUnit')} />
        <StatTile label={t('studio.surge.lastHour')} value={count(s.latest?.calls)} unit={t('studio.callsUnit')}
                  sub={s.latest?.unusual ? kindText(s.latest) : t('studio.surge.normal')} />
      </div>
      <LineChart series={series} height={160} xLabels={label} />
      {flagged.length > 0 && (
        <table className="pillar__table studio__table">
          <thead><tr><th>{t('studio.surge.hour')}</th><th>{t('studio.surge.calls')}</th><th>{t('studio.surge.typical')}</th><th>{t('studio.surge.kind')}</th></tr></thead>
          <tbody>
            {flagged.slice(0, 12).map((h) => (
              <tr key={h.ts}>
                <td>{stamp(h.ts)}</td><td>{count(h.calls)}</td><td>{h.typical == null ? '—' : decimal1(h.typical)}</td>
                <td><Chip tone={h.kind === 'surge' ? 'danger' : 'info'}>{kindText(h)}</Chip></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <Provenance r={r} />
    </Card>
  );
}

// ── KPIs ────────────────────────────────────────────────────────────────────

function KpiCard({ kpis }: { kpis: StudioResult<StudioKpi>[] }) {
  const running = kpis.filter((k) => k.payload.state === 'running').length;
  return (
    <Card title={t('studio.kpis.title')} subtitle={t('studio.kpis.sub', { n: kpis.length, running })}>
      {!kpis.length ? <EmptyState title={t('studio.kpis.none')} body={t('studio.waiting')} /> : (
        <table className="pillar__table studio__table">
          <thead><tr><th>{t('studio.kpis.kpi')}</th><th>{t('studio.kpis.value')}</th><th>{t('studio.kpis.state')}</th><th>{t('studio.kpis.updated')}</th></tr></thead>
          <tbody>
            {kpis.map((r) => {
              const k = r.payload;
              return (
                <tr key={r.key}>
                  <td title={k.description ?? ''}>{k.name.replace(/^ERSS · /, '')}</td>
                  <td>{k.value == null ? <span className="studio__muted">{t('studio.kpis.noValue')}</span> : `${decimal1(k.value)} ${k.unit ?? ''}`}</td>
                  <td><Chip tone={k.state === 'running' ? 'success' : 'neutral'}>{k.state === 'running' ? t('studio.kpis.running') : t('studio.kpis.stopped')}</Chip></td>
                  <td>{k.lastRunAt ? relative(k.lastRunAt) : '—'}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {!running && kpis.length > 0 && <p className="studio__note">{t('studio.kpis.waitingLive')}</p>}
    </Card>
  );
}

// ── Page ────────────────────────────────────────────────────────────────────

export function StudioTab() {
  const { data, error, reload } = useStudio();
  const canPull = useCan('scenario.control');
  const [pulling, setPulling] = useState(false);
  const [pullError, setPullError] = useState<string | null>(null);

  const pull = async () => {
    setPulling(true); setPullError(null);
    try { await api.studioAiPull(); await reload(); } catch (e) { setPullError((e as Error).message); } finally { setPulling(false); }
  };

  if (error && !data) return <ErrorState body={error} />;
  if (!data) return <Skeleton height={320} />;

  const b = data.bridge;
  const models = (data.results.model ?? []) as StudioResult<StudioModel>[];
  const kpis = (data.results['kpi.value'] ?? []) as StudioResult<StudioKpi>[];
  const forecast = data.results.forecast?.[0] as StudioResult<StudioForecast> | undefined;
  const surge = data.results.anomaly?.[0] as StudioResult<StudioSurge> | undefined;
  const failed = Object.entries(b.steps).filter(([, v]) => !v.ok);
  const nothing = !models.length && !kpis.length && !forecast && !surge;

  return (
    <div className="studio">
      <div className="studio__bar">
        <p className="pillar__sub">{t('studio.intro')}</p>
        <div className="studio__status">
          {!b.pullConfigured
            ? <Chip tone="neutral"><CloudOff aria-hidden /> {t('studio.bridge.off')}</Chip>
            : <Chip tone={failed.length ? 'warning' : 'success'}>{b.lastOkAt ? t('studio.bridge.ok', { ago: relative(b.lastOkAt) }) : t('studio.bridge.never')}</Chip>}
          {canPull && b.pullConfigured && (
            <Button variant="ghost" size="sm" onClick={pull} loading={pulling}>
              <RefreshCw aria-hidden /> {t('studio.pullNow')}
            </Button>
          )}
        </div>
      </div>
      {failed.length > 0 && <ErrorState title={t('studio.bridge.partial')} body={failed.map(([k, v]) => `${k}: ${v.error}`).join(' · ')} />}
      {pullError && <ErrorState body={pullError} />}

      {nothing ? <EmptyState title={t('studio.empty.title')} body={b.pullConfigured ? t('studio.waiting') : t('studio.empty.off')} /> : (
        <>
          <div className="pillar__grid">
            {forecast ? <ForecastCard r={forecast} /> : <Card title={t('studio.forecast.title')}><EmptyState title={t('studio.waiting')} /></Card>}
            {surge ? <SurgeCard r={surge} /> : <Card title={t('studio.surge.title')}><EmptyState title={t('studio.waiting')} /></Card>}
          </div>
          <Card title={t('studio.models.title')} subtitle={t('studio.models.sub')}><ModelCards models={models} /></Card>
          <KpiCard kpis={kpis} />
        </>
      )}
    </div>
  );
}
