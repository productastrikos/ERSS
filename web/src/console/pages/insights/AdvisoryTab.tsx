/**
 * AI advisory — what the AI foresaw for each incident, on its own page (like Replay).
 *
 * Two lists, as Replay has its own:
 *
 *   LIVE & THIS SESSION  incidents the AI is forecasting now (or did this session): the
 *                        forecast as it stands, and every version it issued, with what each
 *                        one added.
 *   PAST INCIDENTS       any attended P1/P2 from the record: the forecast the AI would have
 *                        issued at the moment of dispatch — the same engine, re-run with what
 *                        was known then — with each item checked against what happened
 *                        (arrival against target, the hospital pre-alert, the agencies
 *                        notified) and the incident's own timeline.
 *
 * Open from the sidebar, or from an "AI advisory" entry in the alert bell (?incident=REF).
 */

import { useEffect, useMemo, useState } from 'react';
import {
  BrainCircuit, CheckCircle2, CircleCheck, CircleDashed, CircleX, Clock, History, Lightbulb, Radio, TrendingUp, TriangleAlert,
} from 'lucide-react';
import { api } from '../../../lib/api';
import { navigate, useLocation } from '../../../lib/router';
import { t, dateLocale } from '../../../lib/i18n';
import { onSocket } from '../../../lib/socket';
import type { AdvisedIncident, AdvisoryHistory, PastAdvisory, RetroForecast } from '../../../lib/types';
import { Card, EmptyState, ErrorState, Skeleton } from '../../../shared/ui';
import { Foresight } from '../../detail/Foresight';
import { SourceLine } from '../../../shared/source/SourceLine';
import { SourceTag } from '../../../shared/source/SourceTag';
import { MlPrediction } from '../../../shared/source/MlPrediction';
import type { Provenance } from '../../../lib/types';
import './advisory.scss';

const GST = 'Asia/Dubai';
const clock = (iso: string | null | undefined) => (iso
  ? new Intl.DateTimeFormat(dateLocale(), { timeZone: GST, hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(new Date(iso)) : '—');
const dayClock = (iso: string) => new Intl.DateTimeFormat(dateLocale(), { timeZone: GST, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso));
const kindLabel = (k: string) => { const s = t(`kind.${k}`); return s === `kind.${k}` ? k.replace(/_/g, ' ') : s; };
const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s) % 60).padStart(2, '0')}`;
const LIKELIHOOD = { likely: 'insights.advisory.likely', possible: 'insights.advisory.possible', on_track: 'insights.advisory.onTrack' } as const;
const VERDICT = {
  right: { label: 'insights.advisory.verdict.right', icon: CheckCircle2 },
  partly: { label: 'insights.advisory.verdict.partly', icon: TriangleAlert },
  wrong: { label: 'insights.advisory.verdict.wrong', icon: CircleX },
  unknown: { label: 'insights.advisory.verdict.unknown', icon: CircleDashed },
} as const;

function useAdvised() {
  const [list, setList] = useState<AdvisedIncident[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    const load = () => api.live.advisedIncidents().then((r) => alive && setList(r.incidents)).catch((e) => alive && setError((e as Error).message));
    load();
    const every = setInterval(load, 6000);
    const offs = [onSocket('alert:new', load), onSocket('incident:closed', load), onSocket('sim:reset', load)];
    return () => { alive = false; clearInterval(every); offs.forEach((off) => off()); };
  }, []);
  return { list, error };
}

function usePast(priority: 'P1' | 'P2' | null) {
  const [state, setState] = useState<{ key: string; list: PastAdvisory[]; provenance?: Provenance } | null>(null);
  const key = priority ?? 'all';
  useEffect(() => {
    let alive = true;
    api.live.advisoryPast(priority ?? undefined).then((r) => alive && setState({ key, list: r.incidents, provenance: r.provenance })).catch(() => alive && setState({ key, list: [] }));
    return () => { alive = false; };
  }, [key, priority]);
  return state?.key === key ? state : null;
}

function useHistory(ref: string | null) {
  const [h, setH] = useState<{ ref: string; data: AdvisoryHistory } | null>(null);
  useEffect(() => {
    if (!ref) return undefined;
    let alive = true;
    const load = () => api.live.advisoryHistory(ref).then((d) => alive && setH({ ref, data: d })).catch(() => {});
    load();
    const every = setInterval(load, 5000);
    return () => { alive = false; clearInterval(every); };
  }, [ref]);
  return h?.ref === ref ? h.data : null;
}

function useRetro(ref: string | null) {
  const [r, setR] = useState<{ ref: string; data: RetroForecast | null; error: string | null } | null>(null);
  useEffect(() => {
    if (!ref) return undefined;
    let alive = true;
    api.live.advisoryRetro(ref).then((d) => alive && setR({ ref, data: d, error: null })).catch((e) => alive && setR({ ref, data: null, error: (e as Error).message }));
    return () => { alive = false; };
  }, [ref]);
  return r?.ref === ref ? r : null;
}

export function AdvisoryTab() {
  const location = useLocation();
  const params = new URLSearchParams(location.search);
  const asked = params.get('incident');
  const askedPast = params.get('past') === '1';
  const [prio, setPrio] = useState<'P1' | 'P2' | null>(null);
  const { list, error } = useAdvised();
  const pastState = usePast(prio);
  const past = pastState?.list ?? null;

  // The selection: what the URL asks for, else the newest live/session one, else the newest past one.
  const selected = useMemo(() => {
    if (asked) return { ref: asked, past: askedPast };
    if (list?.length) return { ref: list[0].ref, past: false };
    if (past?.length) return { ref: past[0].ref, past: true };
    return null;
  }, [asked, askedPast, list, past]);

  const pick = (ref: string, isPast: boolean) =>
    navigate(`/insights/advisory?incident=${encodeURIComponent(ref)}${isPast ? '&past=1' : ''}`, { replace: true });

  return (
    <div className="advisory">
      <p className="pillar__sub">
        {t('insights.advisory.intro')}
      </p>

      {error && <ErrorState body={error} />}

      <div className="advisory__body">
        <div className="advisory__side">
          <Card title={t('insights.advisory.liveTitle')} subtitle={t('insights.advisory.liveSub')} flush>
            {!list ? <Skeleton height={80} /> : list.length === 0 ? (
              <p className="advisory__none">{t('insights.advisory.liveNone')}</p>
            ) : (
              <ul className="advisory__list">
                {list.map((i) => (
                  <li key={i.ref}>
                    <button type="button" className={!selected?.past && i.ref === selected?.ref ? 'is-active' : ''} onClick={() => pick(i.ref, false)}>
                      <span className="advisory__prio" data-p={i.priority}>{i.priority}</span>
                      <span className="advisory__what">
                        <strong>{i.ref}</strong>
                        <span>{i.complaint ?? kindLabel(i.kind)}</span>
                        <small><Clock aria-hidden /> {clock(i.lastAt)} · {t(i.versions === 1 ? 'insights.advisory.version1' : 'insights.advisory.versionsN', { n: i.versions })} · {t('insights.advisory.foreseen', { n: i.coming })}</small>
                      </span>
                      {i.live ? <em className="is-live"><Radio aria-hidden /> {t('live.live')}</em> : <em>{i.state === 'removed' ? t('asg.state.cleared') : t('detail.inc.closed')}</em>}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card title={t('insights.advisory.pastTitle')} subtitle={t('insights.advisory.pastSub')}
                actions={(
                  <>
                  <SourceTag p={pastState?.provenance} compact />
                  <div className="advisory__filter" role="group" aria-label={t('filter.priority')}>
                    {([null, 'P1', 'P2'] as const).map((p) => (
                      <button key={p ?? 'all'} type="button" aria-pressed={prio === p} onClick={() => setPrio(p)}>{p ?? t('incident.all')}</button>
                    ))}
                  </div>
                  </>
                )} flush>
            {!past ? <Skeleton height={160} /> : past.length === 0 ? <p className="advisory__none">{t('insights.advisory.pastNone')}</p> : (
              <ul className="advisory__list advisory__list--past">
                {past.map((i) => (
                  <li key={i.ref}>
                    <button type="button" className={selected?.past && i.ref === selected.ref ? 'is-active' : ''} onClick={() => pick(i.ref, true)}>
                      <span className="advisory__prio" data-p={i.priority}>{i.priority}</span>
                      <span className="advisory__what">
                        <strong>{i.ref}</strong>
                        <span>{i.complaint ?? kindLabel(i.kind)}{i.zoneName ? ` · ${i.zoneName}` : ''}</span>
                        <small><Clock aria-hidden /> {dayClock(i.reportedAt)} · {i.callsign ?? '—'} · {t('insights.advisory.onScene', { time: mmss(i.responseSec) })}</small>
                      </span>
                      <em className={i.withinTarget === false ? 'is-late' : 'is-ok'}>{i.withinTarget === false ? t('insights.advisory.late') : t('insights.advisory.inTarget')}</em>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>

        <div className="advisory__main">
          {!selected && (list && past) && <EmptyState icon={<BrainCircuit aria-hidden />} title={t('insights.advisory.pickTitle')} body={t('insights.advisory.pickBody')} />}
          {selected && !selected.past && <LiveAdvisory incident={list?.find((i) => i.ref === selected.ref) ?? null} refName={selected.ref} />}
          {selected?.past && <PastAdvisoryView refName={selected.ref} />}
        </div>
      </div>
    </div>
  );
}

// ── A live / this-session incident: the forecast now, and how it changed ─────

function LiveAdvisory({ incident: current, refName }: { incident: AdvisedIncident | null; refName: string }) {
  const history = useHistory(refName);
  return (
    <>
      <header className="advisory__head">
        <TrendingUp aria-hidden />
        <div>
          <strong>{t('insights.advisory.headTitle', { ref: refName })}</strong>
          {current && <span>{current.priority} · {current.complaint ?? kindLabel(current.kind)} · {t('insights.advisory.reportedGst', { time: clock(current.reportedAt) })}</span>}
        </div>
      </header>

      {current?.live && (
        <Card title={t('insights.advisory.nowTitle')} subtitle={t('insights.advisory.nowSub')} flush>
          <div className="advisory__now"><Foresight incidentRef={current.ref} /></div>
        </Card>
      )}

      <Card title={t('insights.advisory.changedTitle')} subtitle={t('insights.advisory.changedSub')} flush>
        {!history ? <Skeleton height={180} /> : (
          <ol className="advisory__versions">
            {history.versions.map((v, n) => (
              <li key={v.at}>
                <div className="advisory__vhead">
                  <span className="advisory__vnum">v{n + 1}</span>
                  <time>{clock(v.at)} GST</time>
                  <strong>{v.headline}</strong>
                </div>
                <ul>
                  {v.items.map((i) => (
                    <li key={i.key} data-tone={i.tone} className={i.isNew ? 'is-new' : ''}>
                      <div className="advisory__itop">
                        <span>{i.likelihood === 'on_track' ? <CircleCheck aria-hidden /> : null}{i.title}</span>
                        <em>{i.isNew ? `${t('insights.advisory.new')} · ` : ''}{t(LIKELIHOOD[i.likelihood])}</em>
                      </div>
                      <p>{i.detail}</p>
                      {i.suggest && <p className="advisory__suggest"><Lightbulb aria-hidden /> {i.suggest}</p>}
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ol>
        )}
        <p className="pillar__footnote advisory__foot"><History aria-hidden /> {t('insights.advisory.rulesNote')}</p>
      </Card>
    </>
  );
}

// ── A past incident: the forecast at dispatch, checked against the record ────

function PastAdvisoryView({ refName }: { refName: string }) {
  const r = useRetro(refName);
  if (!r) return <Skeleton height={320} />;
  if (r.error || !r.data) return <ErrorState title={t('insights.advisory.noneTitle')} body={r.error ?? t('insights.advisory.noneBody')} />;
  const v = r.data.value;
  const s = v.score;
  return (
    <>
      <header className="advisory__head">
        <History aria-hidden />
        <div>
          <strong>{t('insights.advisory.headTitle', { ref: v.incident.ref })} <small className="advisory__badge">{t('insights.advisory.pastBadge')}</small></strong>
          <span>{v.incident.priority} · {v.incident.complaint ?? kindLabel(v.incident.kind)}{v.incident.zoneName ? ` · ${v.incident.zoneName}` : ''} · {t('insights.advisory.reportedGst', { time: dayClock(v.incident.reportedAt) })}</span>
        </div>
      </header>

      <SourceLine items={[r.data.provenance]} />
      <div className="advisory__score">
        <div><span>{t('insights.advisory.issued')}</span><strong>{clock(v.at)}</strong><small>{t('insights.advisory.atDispatch')}</small></div>
        <div><span>{t('insights.advisory.itemsForeseen')}</span><strong>{v.items.length}</strong><small>{v.headline}</small></div>
        <div data-good={s.checked > 0 && s.right === s.checked}><span>{t('insights.advisory.checked')}</span><strong>{s.right}/{s.checked}</strong><small>{t('insights.advisory.happenedAsForecast')}{s.partly ? ` · ${t('insights.advisory.nPartly', { n: s.partly })}` : ''}</small></div>
      </div>

      <MlPrediction ml={v.ml} actualSec={v.ml?.actual?.responseSec} withinTarget={v.ml?.actual?.withinTarget} />

      <Card title={t('insights.advisory.retroTitle')} subtitle={t('insights.advisory.retroSub')} flush>
        <ul className="advisory__retro">
          {v.items.map((i) => {
            const V = VERDICT[i.outcome.verdict];
            return (
              <li key={i.key} data-tone={i.tone}>
                <div className="advisory__itop">
                  <span>{i.likelihood === 'on_track' ? <CircleCheck aria-hidden /> : null}{i.title}</span>
                  <em>{t(LIKELIHOOD[i.likelihood])}</em>
                </div>
                <p>{i.detail}</p>
                <div className="advisory__outcome" data-verdict={i.outcome.verdict}>
                  <V.icon aria-hidden />
                  <div><b>{t(V.label)}</b><span>{i.outcome.text}</span></div>
                </div>
              </li>
            );
          })}
        </ul>
      </Card>

      <Card title={t('insights.advisory.happenedTitle')} subtitle={t('insights.advisory.happenedSub')} flush>
        <ol className="advisory__timeline">
          {v.timeline.map((e, n) => (
            <li key={`${e.label}-${n}`} className={e.key ? 'is-key' : ''}>
              <time>{clock(e.at)}</time><span>{e.label}</span>
            </li>
          ))}
        </ol>
        <p className="pillar__footnote advisory__foot"><History aria-hidden /> {r.data.caveats.at(-1)}. {t('insights.advisory.noConfidence')}</p>
      </Card>
    </>
  );
}
