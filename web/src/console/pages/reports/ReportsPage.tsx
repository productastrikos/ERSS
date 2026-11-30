/**
 * Reports — every incident the trial has handled, kept and reportable.
 *
 * Live incidents and completed ones alike (a PoC restart archives every COMPLETED response
 * rather than deleting it, sim/live.js reset), from the camera and from the citizen app.
 * Each row opens its incident report in the studio — preview, edit, then PDF or Excel — and
 * the register itself downloads the same way. Scoped by the server to what this person may
 * see (services/reports.js register).
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { FileText, RefreshCw, Search } from 'lucide-react';
import type { ReportRow } from '../../../lib/types';
import { api, ApiError } from '../../../lib/api';
import { t } from '../../../lib/i18n';
import { onSocket } from '../../../lib/socket';
import { useUser } from '../../../lib/stores/session';
import { Button, EmptyState, ErrorState, Segmented, Skeleton } from '../../../shared/ui';
import { ExportButton } from '../../../shared/report/ExportButton';
import { openReport } from '../../../shared/report/store';
import { gstDateTime, mmss, tableDoc, type Tone } from '../../../shared/report/doc';
import './reports.scss';

type Period = '1' | '7' | '30';
type Source = 'all' | 'sensor' | 'app_sos';

const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};

export function ReportsPage() {
  const user = useUser();
  const [period, setPeriod] = useState<Period>('7');
  const [source, setSource] = useState<Source>('all');
  const [q, setQ] = useState('');
  const [rows, setRows] = useState<ReportRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(() => api.reports.register(Number(period))
    .then((r) => { setRows(r); setError(null); })
    .catch((e: ApiError) => setError(e.message)), [period]);
  const refresh = () => { setLoading(true); void load().finally(() => setLoading(false)); };

  useEffect(() => {
    void load();
    const again = () => { void load(); };
    const id = window.setInterval(again, 30_000);
    const offs = [onSocket('incident:closed', again), onSocket('incident:new', again), onSocket('sim:reset', again)];
    return () => { window.clearInterval(id); for (const off of offs) off(); };
  }, [load]);

  const shown = useMemo(() => (rows ?? []).filter((r) =>
    (source === 'all' || r.source === source)
    && (!q.trim() || `${r.ref} ${r.kindLabel} ${r.place ?? ''} ${r.callsign ?? ''} ${r.hospital ?? ''}`.toLowerCase().includes(q.trim().toLowerCase()))),
  [rows, source, q]);

  const responded = shown.filter((r) => r.responseSec != null);
  const within = responded.filter((r) => r.withinTarget).length;
  const facts: Array<{ label: string; value: string; tone?: Tone }> = [
    { label: t('reports.page.incidents'), value: String(shown.length) },
    { label: t('reports.page.withinTarget'), value: responded.length ? t('reports.page.withinValue', { pct: Math.round((within / responded.length) * 100), within, n: responded.length }) : '—', tone: responded.length && within / responded.length >= 0.9 ? 'good' : 'warn' },
    { label: t('detail.unit.medianResponse'), value: mmss(median(responded.map((r) => r.responseSec as number))) },
    { label: t('reports.page.prealerts'), value: String(shown.filter((r) => r.prealerted).length) },
    { label: t('reports.page.withWearable'), value: String(shown.filter((r) => r.hasVitals).length) },
  ];

  const register = () => tableDoc({
    key: `incident-register_${period}d`,
    eyebrow: t('reports.page.registerEyebrow'),
    title: period === '1' ? t('reports.page.registerTitle24') : t('reports.page.registerTitleN', { n: period }),
    subtitle: `${t(source === 'all' ? 'reports.page.srcAll' : source === 'sensor' ? 'reports.page.srcSensor' : 'reports.page.srcApp')}${q.trim() ? ` · ${t('reports.page.matching', { q: q.trim() })}` : ''} · ${t('reports.page.asAt', { time: gstDateTime(new Date().toISOString()) })}`,
    generatedBy: user?.name ?? null,
    facts,
    classification: t('reports.page.classification'),
    columns: [
      { key: 'ref', label: t('reports.page.incident'), width: 1.4 }, { key: 'reported', label: t('reports.page.raisedGst'), width: 1.6 }, { key: 'kind', label: t('reports.doc.type'), width: 1.4 },
      { key: 'priority', label: t('filter.priority'), width: 0.6 }, { key: 'source', label: t('reports.doc.raisedBy'), width: 1.3 }, { key: 'place', label: t('reports.page.place'), width: 1.6 },
      { key: 'unit', label: t('detail.inc.col.ambulance'), width: 1.1 }, { key: 'response', label: t('incident.response'), align: 'right', width: 0.8 }, { key: 'hospital', label: t('detail.inc.hospital'), width: 1.6 }, { key: 'status', label: t('reports.page.status'), width: 0.9 },
    ],
    rows: shown.map((r) => ({
      ref: r.ref, reported: gstDateTime(r.reportedAt), kind: r.kindLabel, priority: r.priority, source: r.sourceLabel, place: r.place ?? '',
      unit: r.callsign ?? '', response: mmss(r.responseSec), hospital: r.hospital ?? '', status: r.live ? t('live.live') : t('detail.inc.closed'),
    })),
    tones: shown.map((r) => (r.withinTarget == null ? null : r.withinTarget ? 'good' : 'warn')),
  });

  return (
    <div className="page reports">
      <div className="page__head">
        <div>
          <h2 className="page__title"><FileText aria-hidden /> {t('nav.reports')}</h2>
          <div className="page__sub">{t('reports.page.sub')}</div>
        </div>
        <div className="page__actions">
          <Button variant="ghost" size="sm" onClick={refresh} loading={loading}><RefreshCw aria-hidden /> {t('reports.page.refresh')}</Button>
          <ExportButton label={t('reports.page.exportRegister')} build={register} />
        </div>
      </div>

      <div className="reports__filters">
        <Segmented<Period> value={period} ariaLabel={t('reports.page.period')} onChange={setPeriod}
          options={[{ value: '1', label: t('reports.page.p24h') }, { value: '7', label: t('reports.page.p7d') }, { value: '30', label: t('reports.page.p30d') }]} />
        <Segmented<Source> value={source} ariaLabel={t('reports.doc.raisedBy')} onChange={setSource}
          options={[{ value: 'all', label: t('incident.all') }, { value: 'sensor', label: t('reports.page.camera') }, { value: 'app_sos', label: t('reports.page.citizenSos') }]} />
        <label className="reports__search">
          <Search aria-hidden />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('reports.page.searchPlaceholder')} aria-label={t('reports.page.searchAria')} />
        </label>
      </div>

      <div className="reports__facts">
        {facts.map((f) => (
          <div key={f.label} className="reports__fact" data-tone={f.tone}>
            <span>{f.label}</span><strong>{f.value}</strong>
          </div>
        ))}
      </div>

      {error ? <ErrorState title={t('reports.page.loadFail')} body={error} onRetry={refresh} />
        : !rows ? <Skeleton height={320} />
          : shown.length === 0 ? <EmptyState icon={<FileText aria-hidden />} title={t('reports.page.emptyTitle')} body={t('reports.page.emptyBody')} />
            : (
              <div className="reports__table-wrap">
                <table className="reports__table">
                  <thead>
                    <tr>
                      <th>{t('reports.page.incident')}</th><th>{t('reports.page.raised')}</th><th>{t('reports.doc.type')}</th><th>{t('reports.doc.raisedBy')}</th><th>{t('reports.page.place')}</th><th>{t('detail.inc.col.ambulance')}</th>
                      <th className="is-num">{t('incident.response')}</th><th>{t('detail.inc.hospital')}</th><th>{t('reports.page.status')}</th><th aria-label={t('reports.studio.report')} />
                    </tr>
                  </thead>
                  <tbody>
                    {shown.map((r) => (
                      <tr key={r.ref}>
                        <td className="mono">{r.ref}</td>
                        <td>{gstDateTime(r.reportedAt).replace(' GST', '')}</td>
                        <td><span className={`prio prio--${r.priority}`}>{r.priority}</span> {r.kindLabel}</td>
                        <td>{r.sourceLabel}</td>
                        <td>{r.place ?? '—'}</td>
                        <td>{r.callsign ?? '—'}</td>
                        <td className="is-num" data-tone={r.withinTarget == null ? undefined : r.withinTarget ? 'good' : 'bad'}>{mmss(r.responseSec)}</td>
                        <td>{r.hospital ?? '—'}{r.prealerted && <span className="reports__tag" title={t('reports.page.prealertedTitle')}>{t('reports.page.prealerted')}</span>}</td>
                        <td>{r.live ? <span className="reports__live">{t('live.live')}</span> : t('detail.inc.closed')}{r.hasVitals && <span className="reports__tag" title={t('reports.page.vitalsTitle')}>{t('reports.page.vitals')}</span>}</td>
                        <td>
                          <Button size="sm" variant="secondary" onClick={() => openReport({ kind: 'incident', ref: r.ref })}>
                            <FileText aria-hidden /> {t('reports.studio.report')}
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
    </div>
  );
}
