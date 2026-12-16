/**
 * Data sources — every API the console's subsystems read, and where its data comes from right
 * now (server/services/dataCatalogue.js):
 *
 *   Astrikos Studio   analytics computed by a Studio flow, with the flow and its time
 *   ERSS fallback     Studio could not answer in time, so ERSS computed it (and why)
 *   Studio ML         a prediction made by one of Studio's models
 *   Live · ERSS       ERSS's live operations: dispatch, ambulances, calls, the record
 *
 * Below the list: the Studio flows behind the pages, the connection to Studio, and Studio's ML
 * models, which can be checked against the latest completed responses on demand.
 */

import { useCallback, useEffect, useState } from 'react';
import { BrainCircuit, Database, ExternalLink, Loader2, Radio, Server, ShieldCheck, Workflow } from 'lucide-react';
import { api } from '../../../lib/api';
import { t, dateLocale } from '../../../lib/i18n';
import { onSocket } from '../../../lib/socket';
import { Card, ErrorState, Skeleton } from '../../../shared/ui';
import { StatTile } from '../../../shared/charts';
import { hhmm, sourceExplanation } from '../../../shared/source/explain';
import { checkLine } from '../../../shared/source/mlCheck';
import type { DataCatalogue, DataCatalogueApi } from '../../../lib/types';
import './datasources.scss';

const REFRESH_MS = 15_000;

function SourceCell({ a }: { a: DataCatalogueApi }) {
  if (a.kind === 'live') return <span className="ds-chip is-live"><Radio aria-hidden /> {t('ds.state.live')}</span>;
  if (a.kind === 'erss') return <span className="ds-chip is-erss"><Server aria-hidden /> {t('ds.state.erss')}</span>;
  if (a.kind === 'model') {
    if (a.reason === 'model-failed-check') return <span className="ds-chip is-fallback"><BrainCircuit aria-hidden /> {t('ds.state.modelHeld')}<small>{t('ds.state.modelHeldWhy')}</small></span>;
    return a.lastStudioAt
      ? <span className="ds-chip is-studio"><BrainCircuit aria-hidden /> {t('ds.state.model', { time: hhmm(a.lastStudioAt) })}</span>
      : <span className="ds-chip is-pending"><BrainCircuit aria-hidden /> {t('ds.state.modelNone')}</span>;
  }
  if (a.source === 'studio') {
    return (
      <span className="ds-chip is-studio" title={sourceExplanation({ source: 'studio', name: a.studio ?? undefined, computedAt: a.lastStudioAt })}>
        <BrainCircuit aria-hidden /> {t('ds.state.studio', { time: hhmm(a.lastStudioAt) })}
      </span>
    );
  }
  if (a.source === 'erss') {
    const local = a.reason === 'local-mode';
    return (
      <span className={`ds-chip ${local ? 'is-erss' : 'is-fallback'}`}>
        <Server aria-hidden /> {local ? t('ds.state.local') : t('ds.state.fallback')}
        {!local && <small>{sourceExplanation({ source: 'erss', reason: a.reason, studioAt: a.lastStudioAt })}</small>}
      </span>
    );
  }
  return <span className="ds-chip is-pending">{t('ds.state.notAsked')}</span>;
}

function ComputedBy({ a }: { a: DataCatalogueApi }) {
  if (a.kind === 'live') return <span className="ds-muted">{t('ds.live.note')}</span>;
  if (a.kind === 'model') return <span className="ds-flow"><b>{a.studio}</b>{a.model && <code>{a.model}</code>}</span>;
  if (a.kind !== 'studio') return <span className="ds-muted">—</span>;
  return (
    <span className="ds-flow">
      <b>{a.studio}</b>
      {a.flow && (
        <span className="ds-flow__path">
          <code>{a.flow.path ?? '—'}</code>
          {a.flow.link && <a href={a.flow.link} target="_blank" rel="noopener noreferrer">{t('source.line.open')} <ExternalLink aria-hidden /></a>}
        </span>
      )}
      {a.queue && a.queue.answers > 0 && (
        <small>
          {t('ds.queue', { answers: a.queue.answers, ms: a.queue.msP50 ?? '—' })}
          {a.queue.waiting > 0 && ` · ${t('ds.queue.waiting', { n: a.queue.waiting })}`}
        </small>
      )}
    </span>
  );
}

export function DataSourcesPage() {
  const [data, setData] = useState<DataCatalogue | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);

  const load = useCallback((backtest = false) => {
    if (backtest) setChecking(true);
    return api.studioCatalogue(backtest)
      .then((d) => { setData((prev) => (backtest || !prev?.ml.backtest ? d : { ...d, ml: { ...d.ml, backtest: prev.ml.backtest } })); setError(null); })
      .catch((e) => setError((e as Error).message))
      .finally(() => backtest && setChecking(false));
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
    const id = setInterval(() => void load(), REFRESH_MS);
    const offA = onSocket('analytics:source', () => void load());
    const offB = onSocket('studio:result', () => void load());
    return () => { clearInterval(id); offA(); offB(); };
  }, [load]);

  const s = data?.summary;
  const studioTotal = s ? s.studio : 0;
  const b = data?.bridge;
  const bt = data?.ml.backtest;

  return (
    <div className="page datasources">
      <div className="page__head">
        <div>
          <h2 className="page__title"><Database aria-hidden /> {t('nav.dataSources')}</h2>
          <div className="page__sub">{t('ds.sub')}</div>
        </div>
      </div>

      {!data && !error && <Skeleton height={360} />}
      {error && !data && <ErrorState body={error} />}

      {data && s && (
        <>
          <div className="datasources__tiles">
            <Card><StatTile label={t('ds.tile.onStudio')} value={`${s.onStudioNow}/${studioTotal}`} sub={t('ds.tile.onStudioSub', { n: s.onStudioNow, total: studioTotal })} /></Card>
            <Card><StatTile label={t('ds.tile.fallback')} value={String(s.fallback)} sub={t('ds.tile.fallbackSub', { n: s.notAskedYet })} /></Card>
            <Card><StatTile label={t('ds.tile.predictions')} value={String(data.ml.predictions?.predictions ?? 0)} sub={t('ds.tile.predictionsSub', { n: data.ml.predictions?.today ?? 0 })} /></Card>
            <Card><StatTile label={t('ds.tile.live')} value={String(s.live)} sub={t('ds.tile.liveSub', { n: s.live })} /></Card>
          </div>

          {b && (
            <div className={`datasources__bridge${b.lastError ? ' is-bad' : ''}`} role="note">
              <ShieldCheck aria-hidden />
              <b>{t('ds.bridge.title')}</b>
              {b.studioUrl && <code>{b.studioUrl}</code>}
              <span>{b.pullConfigured ? t('ds.bridge.pull', { sec: b.pullSec }) : t('ds.bridge.pullOff')}</span>
              <span>{b.pushConfigured ? t('ds.bridge.push') : t('ds.bridge.pushOff')}</span>
              {b.pullConfigured && (b.lastError
                ? <span className="is-bad">{t('ds.bridge.error', { error: b.lastError })}</span>
                : <span>{t('ds.bridge.ok', { time: b.lastOkAt ? `${hhmm(b.lastOkAt)} GST` : t('ds.never') })}</span>)}
            </div>
          )}

          <Card title={t('ds.apis.title')} subtitle={t('ds.apis.sub')} flush>
            <div className="datasources__scroll">
              <table className="u-table datasources__table">
                <thead>
                  <tr>
                    <th>{t('ds.col.subsystem')}</th><th>{t('ds.col.api')}</th><th>{t('ds.col.data')}</th>
                    <th>{t('ds.col.source')}</th><th>{t('ds.col.flow')}</th>
                  </tr>
                </thead>
                <tbody>
                  {data.apis.map((a, i) => (
                    <tr key={`${a.api}-${i}`} data-kind={a.kind}>
                      <td className="datasources__sub">{data.apis[i - 1]?.subsystem === a.subsystem ? '' : a.subsystem}</td>
                      <td><code>{a.api}</code></td>
                      <td>{a.what}</td>
                      <td><SourceCell a={a} /></td>
                      <td><ComputedBy a={a} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>

          <Card title={t('ds.flows.title')} subtitle={t('ds.flows.sub')} flush>
            <div className="datasources__scroll">
              <table className="u-table datasources__table">
                <thead>
                  <tr>
                    <th>{t('ds.flows.col.flow')}</th><th>{t('ds.flows.col.endpoints')}</th><th>{t('ds.flows.col.views')}</th>
                    <th>{t('ds.flows.col.answers')}</th><th>{t('ds.flows.col.ms')}</th><th>{t('ds.flows.col.last')}</th>
                  </tr>
                </thead>
                <tbody>
                  {data.flows.map((f) => (
                    <tr key={f.flow}>
                      <td>
                        <span className="ds-flow">
                          <b><Workflow aria-hidden /> {f.title}</b>
                          <span className="ds-flow__path">
                            <code>{f.path}</code>
                            {f.link && <a href={f.link} target="_blank" rel="noopener noreferrer">{t('source.line.open')} <ExternalLink aria-hidden /></a>}
                          </span>
                        </span>
                      </td>
                      <td><code>{f.endpoints.join(' · ')}</code></td>
                      <td className="numeric">{f.active}{f.waiting > 0 && <small> · {t('ds.queue.waiting', { n: f.waiting })}</small>}</td>
                      <td className="numeric">{f.answers}</td>
                      <td className="numeric">{f.msP50 != null ? `${f.msP50} ms` : '—'}</td>
                      <td>{f.lastAnswer ? `${hhmm(f.lastAnswer)} GST` : t('ds.never')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>

          <Card title={t('ds.ml.title')} subtitle={t('ds.ml.sub')}
                actions={(
                  <button type="button" className="u-btn u-btn--secondary u-btn--sm" disabled={checking || !data.ml.models.length} onClick={() => void load(true)}>
                    {checking ? <><Loader2 className="u-spin" aria-hidden /> {t('ds.ml.checking')}</> : t('ds.ml.check')}
                  </button>
                )}>
            {!data.ml.models.length ? <p className="ds-muted">{t('ds.ml.none')}</p> : (
              <>
                {bt && ('error' in bt
                  ? <p className="datasources__bt is-bad">{t('ds.ml.backtestFailed', { error: bt.error })}</p>
                  : (
                    <div className="datasources__bt">
                      <p>{checkLine(bt)}</p>
                      <p className={bt.responsePasses ? 'is-ok' : 'is-bad'}>{t(bt.responsePasses ? 'ds.ml.responsePass' : 'ds.ml.responseHeld')}</p>
                      <p className={bt.targetPasses ? 'is-ok' : 'is-bad'}>{t(bt.targetPasses ? 'ds.ml.targetPass' : 'ds.ml.targetHeld')}</p>
                    </div>
                  ))}
                {data.ml.predictions && (
                  <p className="ds-muted">{t('ds.ml.predictions', { n: data.ml.predictions.predictions, today: data.ml.predictions.today, ms: data.ml.predictions.msP50 ?? '—' })}</p>
                )}
                <div className="datasources__models">
                  {data.ml.models.map((m) => (
                    <div key={m.key} className="datasources__model">
                      <div className="datasources__model-top"><BrainCircuit aria-hidden /> <b>{m.execution}</b></div>
                      <div>{m.algorithm} · {m.task}{m.target ? ` → ${m.target}` : ''}</div>
                      <code>{m.file}</code>
                      <dl>
                        {Object.entries(m.metrics ?? {}).slice(0, 4).map(([k, v]) => (
                          <div key={k}><dt>{k}</dt><dd>{typeof v === 'number' ? Math.round(v * 1000) / 1000 : String(v)}</dd></div>
                        ))}
                      </dl>
                      <small>{t('ds.ml.trained', { time: m.trainedAt ? new Date(m.trainedAt).toLocaleString(dateLocale(), { timeZone: 'Asia/Dubai', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—' })}</small>
                    </div>
                  ))}
                </div>
              </>
            )}
          </Card>
        </>
      )}
    </div>
  );
}
