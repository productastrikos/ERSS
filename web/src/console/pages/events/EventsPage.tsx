/**
 * Events — event prediction and medical-cover planning.
 *
 * Pick a planned mass gathering (New Year's Eve at the Burj Khalifa, a light show, a city
 * run) and the AI lays out what the night will look like and where the ambulances should
 * stand: the crowd in each viewing area slot by slot (Fruin level of service), the exits
 * that will run over capacity on the way out, the patients to expect, how many crews that
 * needs — and the staging posts for each phase, chosen to cover the most predicted demand
 * (crowd, exit surges and the streets that already generate calls at these hours).
 *
 * The map is the plan: scrub the timeline and the crowd fills, the phase changes and the
 * posts move. Every figure is a rule over the organiser's numbers and the call history
 * (server/engines/eventPlan.js) — the method and its caveats are printed under the plan.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Ambulance, ArrowRight, BrainCircuit, CalendarRange, CheckCircle2, Clock, Footprints, History, Hospital, Lightbulb,
  Loader2, MapPin, Pause, Play, ShieldCheck, Users,
} from 'lucide-react';
import { api } from '../../../lib/api';
import { count } from '../../../lib/format';
import { t, dateLocale } from '../../../lib/i18n';
import { toast } from '../../../lib/stores/toast';
import type { EventExitLoad, EventFinding, EventPhaseKey, EventPlan, EventPost, EventSummary, FruinBand } from '../../../lib/types';
import { ErrorState, Skeleton } from '../../../shared/ui';
import { SourceLine } from '../../../shared/source/SourceLine';
import { MapCanvas, type MapCanvasHandle } from '../../../shared/map/MapCanvas';
import { createMapView, setLayerData, type MapSelection } from '../../../shared/map/layerRegistry';
import { buildingsLayer } from '../../../shared/map/layers';
import { eventPlanLayer, EMPTY_EVENT_MAP, DEFAULT_TOGGLES, LOS_TOKEN, type EventLayerToggles } from '../../../shared/map/layers/eventPlan';
import '../pillar.scss';
import './events.scss';

const eventMap = createMapView('events', [eventPlanLayer, buildingsLayer], { persist: false, visible: { buildings: false } });

const GST = 'Asia/Dubai';
const clock = (iso: string | null | undefined) => (iso
  ? new Intl.DateTimeFormat(dateLocale(), { timeZone: GST, hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso)) : '—');
const day = (iso: string) => new Intl.DateTimeFormat(dateLocale(), { timeZone: GST, weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(iso));
const k = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 100_000 ? 0 : 1)}k` : String(n));

// i18n keys, resolved with t() at render time (never at module load).
const LOS_LABEL: Record<FruinBand, string> = { A: 'map.legend.flowFree', B: 'events.los.B', C: 'events.los.C', D: 'events.los.D', E: 'events.los.E', F: 'events.los.F' };
const PHASE_LABEL: Record<EventPhaseKey, string> = { buildup: 'events.phase.buildup', peak: 'events.phase.peak', egress: 'events.phase.egress' };
const LAYER_TOGGLES = [['crowd', 'map.layer.crowd'], ['posts', 'events.layer.posts'], ['closures', 'events.layer.closures'], ['history', 'events.layer.history'], ['reach', 'events.layer.reach'], ['context', 'events.layer.context']] as const;
const FINDING_ICON: Record<string, typeof Lightbulb> = { crush: Users, load: Ambulance, history: History, cover: ShieldCheck, hospital: Hospital };

export function EventsPage() {
  const [events, setEvents] = useState<EventSummary[] | null>(null);
  const [ref, setRef] = useState<string | null>(null);
  const [plan, setPlan] = useState<EventPlan | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [slotIdx, setSlotIdx] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [selectedPost, setSelectedPost] = useState<string | null>(null);
  const [show, setShow] = useState<EventLayerToggles>(DEFAULT_TOGGLES);
  const [hover, setHover] = useState<{ kind: string; data: unknown; x: number; y: number } | null>(null);
  const [approving, setApproving] = useState(false);
  const mapRef = useRef<MapCanvasHandle>(null);

  useEffect(() => {
    api.events.list().then((list) => {
      setEvents(list);
      // Open on the Burj Khalifa New Year's Eve — the night the subsystem exists for.
      setRef((r) => r ?? (list.find((e) => e.ref === 'EVT-NYE27') ?? list[0])?.ref ?? null);
    }).catch((e) => setError((e as Error).message));
  }, []);

  useEffect(() => {
    if (!ref) return;
    let cancelled = false;
    // Reset the view for the newly picked event before its plan arrives.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLoading(true); setError(null); setSelectedPost(null); setPlaying(false);
    api.events.plan(ref).then((p) => {
      if (cancelled) return;
      setPlan(p);
      // Start on the focus moment — the fullest the night gets.
      const i = p.value.slots.findIndex((s) => s.at === p.value.peak.at);
      setSlotIdx(Math.max(0, i));
    }).catch((e) => !cancelled && setError((e as Error).message)).finally(() => !cancelled && setLoading(false));
    return () => { cancelled = true; };
  }, [ref]);

  const v = plan?.value ?? null;
  const slot = v?.slots[slotIdx] ?? null;
  const phase = v && slot ? v.phases.find((p) => p.key === slot.phase) ?? null : null;
  const phaseMoves = v && phase ? v.moves.filter((m) => m.phase === phase.key) : [];

  // The map follows the plan, the time and the toggles.
  useEffect(() => {
    setLayerData(eventMap, 'event', v ? {
      geometry: v.geometry, slot, phase, moves: v.moves, exits: v.exits, hotspots: v.hotspots,
      stations: v.stations, hospitals: v.hospitals, reachM: v.reachM, selectedPost, show,
      hovered: hover ? (hover.data as { ref?: string }).ref ?? null : null,
    } : EMPTY_EVENT_MAP);
  }, [v, slot, phase, selectedPost, show, hover]);

  // Frame the event whenever a different one is picked.
  useEffect(() => {
    if (!v) return;
    const g = v.geometry;
    // Frame the crowd and the focus — the posts sit among them; outlying sites and exits would only zoom the map out.
    const pts = [...g.zones, g.focus];
    const lngs = pts.map((p) => p.lng); const lats = pts.map((p) => p.lat);
    const pad = 0.0016;
    mapRef.current?.map()?.fitBounds(
      [[Math.min(...lngs) - pad, Math.min(...lats) - pad], [Math.max(...lngs) + pad, Math.max(...lats) + pad]],
      { duration: 900, pitch: 45, bearing: -18, padding: 30 },
    );
  }, [v?.summary.ref]);   // eslint-disable-line react-hooks/exhaustive-deps

  // The night as a time-lapse, one slot at a time.
  useEffect(() => {
    if (!playing || !v) return;
    const id = setInterval(() => setSlotIdx((i) => (i + 1 >= v.slots.length ? 0 : i + 1)), 650);
    return () => clearInterval(id);
  }, [playing, v]);

  const goPhase = (key: EventPhaseKey) => {
    if (!v) return;
    setPlaying(false);
    // The fullest slot of that phase — what the posts for it were chosen against.
    let best = -1;
    v.slots.forEach((s, i) => { if (s.phase === key && (best < 0 || s.people > v.slots[best].people)) best = i; });
    if (key === 'egress') best = v.slots.findIndex((s) => s.phase === 'egress');
    if (best >= 0) setSlotIdx(best);
  };

  const focusPost = (postRef: string) => {
    const p = phase?.posts.find((x) => x.ref === postRef);
    if (!p) return;
    setSelectedPost(postRef);
    mapRef.current?.map()?.easeTo({ center: [p.lng, p.lat], zoom: 15, duration: 700 });
  };

  const onHover = (h: { selection: MapSelection; point: { x: number; y: number } } | null) => {
    if (!h || h.selection.layerId !== 'event') { setHover((cur) => (cur ? null : cur)); return; }
    setHover({ kind: h.selection.kind, data: h.selection.data, x: h.point.x, y: h.point.y });
  };

  const onSelect = (s: MapSelection | null) => {
    if (s?.layerId === 'event' && s.kind === 'post') setSelectedPost(s.id);
    else setSelectedPost(null);
  };

  const approve = async () => {
    if (!v) return;
    setApproving(true);
    try {
      const out = await api.events.approve(v.summary.ref);
      setEvents((list) => list?.map((e) => (e.ref === out.ref ? out : e)) ?? list);
      setPlan((p) => (p ? { ...p, value: { ...p.value, summary: out } } : p));
      toast({ level: 'success', title: t('events.toast.approved'), body: t('events.toast.approvedBody', { amb: v.need.ambulances, posts: phase?.posts.length ?? v.need.posts, short: v.summary.short }) });
    } catch (e) {
      toast({ level: 'danger', title: t('events.toast.failed'), body: (e as Error).message });
    } finally {
      setApproving(false);
    }
  };

  const worstNow = useMemo(() => (slot ? [...slot.zones].sort((a, b) => b.density - a.density)[0] : null), [slot]);
  const worstNowName = v && worstNow ? v.geometry.zones.find((z) => z.ref === worstNow.ref)?.name : null;
  const patientsNow = v && slot ? v.patients.curve.find((c) => c.at === slot.at)?.perHour ?? null : null;

  return (
    <div className="pillar events">
      <div className="pillar__head">
        <h1 className="pillar__title"><CalendarRange aria-hidden /> {t('nav.events')}</h1>
        <span className="events__sub"><BrainCircuit aria-hidden /> {t('events.subtitle')}</span>
      </div>

      {/* The event picker */}
      <div className="events__picker" role="tablist" aria-label={t('events.pickerAria')}>
        {!events && !error && <Skeleton height={86} />}
        {events?.map((e) => (
          <button key={e.ref} type="button" role="tab" aria-selected={e.ref === ref}
                  className={`events__pick${e.ref === ref ? ' is-active' : ''}`} onClick={() => setRef(e.ref)}>
            <span className="events__pick-top">
              <strong>{e.short}</strong>
              {e.approved ? <em data-tone="good"><CheckCircle2 aria-hidden /> {t('events.planApproved')}</em>
                : <em data-tone={e.daysAway <= 14 ? 'warn' : 'info'}>{e.status === 'live' ? t('events.liveNow') : t('events.inDays', { n: e.daysAway })}</em>}
            </span>
            <span className="events__pick-name">{e.name}</span>
            <span className="events__pick-meta">
              <span><Clock aria-hidden /> {day(e.focusAt)} · {clock(e.focusAt)}</span>
              <span><Users aria-hidden /> {t('events.expected', { n: k(e.attendance) })}</span>
              <span><MapPin aria-hidden /> {e.venue}</span>
            </span>
          </button>
        ))}
      </div>

      {error && <ErrorState body={error} />}

      <div className={`events__body${loading ? ' is-stale' : ''}`}>
        <section className="events__mapwrap">
          <MapCanvas view={eventMap} ref={mapRef} onSelect={onSelect} onHover={onHover} popups={false}
                     camera={{ center: [55.2744, 25.1972], zoom: 14.2, pitch: 45, bearing: -18 }}>
            {/* Phase chips */}
            {v && (
              <div className="map-control map-control--top-left events__phases" role="group" aria-label={t('events.phaseAria')}>
                {v.phases.map((p) => (
                  <button key={p.key} type="button" aria-pressed={phase?.key === p.key} onClick={() => goPhase(p.key)}>
                    {p.label}<small>{clock(p.from)}</small>
                  </button>
                ))}
              </div>
            )}

            {/* Layer toggles */}
            <div className="map-control map-control--top-right events__toggles">
              {LAYER_TOGGLES.map(([key, lbl]) => (
                <label key={key}>
                  <input type="checkbox" checked={show[key]} onChange={() => setShow((s) => ({ ...s, [key]: !s[key] }))} /> {t(lbl)}
                </label>
              ))}
            </div>

            {/* Legend */}
            <div className="map-control map-control--bottom-left events__legend">
              <span className="events__legend-title">{t('events.legend.title')}</span>
              <ol>
                {(['B', 'C', 'D', 'E', 'F'] as FruinBand[]).map((b) => (
                  <li key={b} title={t(LOS_LABEL[b])}><i style={{ background: `var(${LOS_TOKEN[b]})` }} aria-hidden />{b}</li>
                ))}
              </ol>
              <ul>
                {show.posts && <li><i className="is-post" aria-hidden /> {t('events.legend.post')}</li>}
                {show.closures && <li><i className="is-closed" aria-hidden /> {t('events.legend.closure')}</li>}
                {show.history && <li><i className="is-hot" aria-hidden /> {t('events.legend.hotspot')}</li>}
                {phase?.key === 'egress' && <li><i className="is-exit" aria-hidden /> {t('events.legend.exit')}</li>}
              </ul>
              <span className="events__legend-hint">{t('events.legend.hint')}</span>
            </div>
          </MapCanvas>

          {hover && <HoverCard hover={hover} reachM={v?.reachM ?? 450} />}

          {/* The timeline */}
          {v && slot && (
            <div className="events__time">
              <button type="button" className="events__play" onClick={() => setPlaying((p) => !p)} aria-label={playing ? t('insights.replay.pause') : t('events.playNight')}>
                {playing ? <Pause aria-hidden /> : <Play aria-hidden />}
              </button>
              <div className="events__time-main">
                <div className="events__time-read">
                  <strong>{clock(slot.at)} GST</strong>
                  <span data-phase={slot.phase}>{t(PHASE_LABEL[slot.phase])}</span>
                  <span><Users aria-hidden /> {t('events.onSite', { n: count(slot.people) })}</span>
                  {worstNow && <span>{t('events.busiest', { name: worstNowName ?? '' })} · <b data-los={worstNow.los}>LoS {worstNow.los}</b></span>}
                  {patientsNow != null && <span><Ambulance aria-hidden /> {t('events.patientsPerHour', { n: Math.round(patientsNow) })}</span>}
                </div>
                <input type="range" min={0} max={v.slots.length - 1} value={slotIdx}
                       onChange={(e) => { setPlaying(false); setSlotIdx(Number(e.target.value)); }} aria-label={t('events.timeOfNight')} />
                <div className="events__time-ticks" aria-hidden>
                  {v.slots.map((s, i) => (i % 4 === 0 ? <span key={s.at} style={{ insetInlineStart: `${(i / (v.slots.length - 1)) * 100}%` }}>{clock(s.at)}</span> : null))}
                </div>
              </div>
            </div>
          )}
        </section>

        <aside className="events__advisory">
          {!v && loading && <Skeleton height={420} />}
          {v && (
            <>
              <header className="events__adv-head">
                <BrainCircuit aria-hidden />
                <div>
                  <strong>{t('events.adv.title', { short: v.summary.short })}</strong>
                  <span>{t('events.adv.sub', { day: day(v.summary.focusAt), time: clock(v.peak.at), organiser: v.summary.organiser })}</span>
                </div>
              </header>

              <SourceLine items={[plan?.provenance]} />
              <div className="events__kpis">
                <div><span>{t('events.kpi.peakCrowd')}</span><strong>{k(v.peak.people)}</strong><small>{t('events.kpi.losAt', { los: v.peak.worstZone.los, zone: v.peak.worstZone.name.split(' (')[0] })}</small></div>
                <div><span>{t('incident.patients')}</span><strong>≈{v.patients.presentations}</strong><small>{t('events.kpi.transports', { n: v.patients.transports, rate: v.patients.peakPerHour })}</small></div>
                <div><span>{t('mi.tile.ambulances')}</span><strong>{v.need.ambulances}</strong><small>{t('events.kpi.bikes', { bikes: v.need.bikeTeams, tents: v.need.treatmentTents })}</small></div>
                <div><span>{t('events.kpi.coverAtPeak')}</span><strong>{v.phases.find((p) => p.key === 'peak')?.coveredPct}%</strong><small>{t('events.kpi.stationsAlone', { pct: v.phases.find((p) => p.key === 'peak')?.baselinePct ?? '' })}</small></div>
              </div>

              <section className="events__sec">
                <h3><Lightbulb aria-hidden /> {t('events.expects')}</h3>
                <ul className="events__findings">
                  {v.findings.map((f) => <Finding key={f.key} f={f} />)}
                </ul>
              </section>

              <section className="events__sec">
                <h3><Ambulance aria-hidden /> {t('events.whereToStand', { phase: t(PHASE_LABEL[phase?.key ?? 'peak']) })}
                  <small>{t('events.postsCount', { n: phase?.posts.length ?? 0, pct: phase?.coveredPct ?? 0 })}</small></h3>
                <ol className="events__posts">
                  {phase?.posts.map((p) => (
                    <li key={p.ref}>
                      <button type="button" className={p.ref === selectedPost ? 'is-active' : ''} onClick={() => focusPost(p.ref)}>
                        <span className="events__rank">{p.rank}</span>
                        <span className="events__post-main">
                          <strong>{p.name}</strong>
                          <span className="events__crew">{p.crew.label}{p.access === 'emergency_lane' ? ` · ${t('events.emergencyLane')}` : ''}</span>
                          <span className="events__bars" aria-label={t('events.coversAria', { pct: p.coversPct })}>
                            <i style={{ width: `${p.covers.crowd}%` }} data-k="crowd" />
                            <i style={{ width: `${p.covers.exits}%` }} data-k="exits" />
                            <i style={{ width: `${p.covers.history}%` }} data-k="history" />
                          </span>
                          <span className="events__why">
                            {p.areas.length ? t('events.coversAreas', { areas: `${p.areas.slice(0, 2).join(', ')}${p.areas.length > 2 ? ` +${p.areas.length - 2}` : ''}` }) : t('events.coversHotspots')}
                            {p.hotspotsInReach ? ` · ${t('events.hotspotsN', { n: p.hotspotsInReach })}` : ''}
                          </span>
                          {selectedPost === p.ref && (
                            <span className="events__post-more">
                              {p.from && <span><Ambulance aria-hidden /> {t('events.crewsFromKm', { name: p.from.name, km: (p.from.distanceM / 1000).toFixed(1) })}</span>}
                              {p.hospital && <span><Hospital aria-hidden /> {p.hospital.name} · {p.hospital.roadKm} km · ~{p.hospital.minutes} min</span>}
                              <span>{t('events.demandCovered', { crowd: p.covers.crowd, exits: p.covers.exits, history: p.covers.history })}</span>
                            </span>
                          )}
                        </span>
                        <span className="events__pct">{p.coversPct}%</span>
                      </button>
                    </li>
                  ))}
                </ol>
                <p className="events__bars-key"><i data-k="crowd" /> {t('events.key.crowd')} <i data-k="exits" /> {t('events.key.exits')} <i data-k="history" /> {t('events.key.history')}</p>
              </section>

              {v.moves.length > 0 && (
                <section className="events__sec">
                  <h3><Footprints aria-hidden /> {t('events.moves')}</h3>
                  <ul className="events__moves">
                    {v.moves.map((m, i) => (
                      <li key={i} className={phaseMoves.includes(m) ? 'is-now' : ''}>
                        <time>{clock(m.at)}</time>
                        <span>{m.from?.name ?? t('events.reserve')}</span><ArrowRight aria-hidden /><strong>{m.to.name}</strong>
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              <div className="events__approve">
                {v.summary.approved
                  ? <p><CheckCircle2 aria-hidden /> {t('events.approvedBy', { by: v.summary.approved.by, time: clock(v.summary.approved.at) })}</p>
                  : (
                    <button type="button" className="u-btn u-btn--primary" disabled={approving} onClick={() => void approve()}>
                      {approving ? <Loader2 className="spin" aria-hidden /> : <ShieldCheck aria-hidden />} {t('events.approve')}
                    </button>
                  )}
              </div>

              <p className="pillar__footnote">
                {t('events.methodLine', { method: plan!.method, caveats: plan!.caveats.join(' · ') })}
              </p>
            </>
          )}
        </aside>
      </div>
    </div>
  );
}

/** What the pointer is over — every figure the map no longer prints on itself. */
function HoverCard({ hover, reachM }: { hover: { kind: string; data: unknown; x: number; y: number }; reachM: number }) {
  const style = { insetInlineStart: hover.x + 14, insetBlockStart: hover.y + 14 };
  if (hover.kind === 'zone') {
    const z = hover.data as { name: string; areaM2: number; now?: { persons: number; density: number; los: FruinBand } };
    if (!z.now) return null;
    return (
      <div className="events__tip" style={style} aria-hidden>
        <strong>{z.name}</strong>
        <span><b data-los={z.now.los}>{t('events.tip.los', { los: z.now.los, label: t(LOS_LABEL[z.now.los]) })}</b></span>
        <span>{t('events.tip.people', { people: count(z.now.persons), density: z.now.density, area: count(z.areaM2) })}</span>
      </div>
    );
  }
  if (hover.kind === 'post') {
    const p = hover.data as EventPost;
    return (
      <div className="events__tip" style={style} aria-hidden>
        <strong>{t('events.tip.post', { rank: p.rank, name: p.name })}</strong>
        <span>{p.crew.label}</span>
        <span>{t('events.tip.covers', { pct: p.coversPct, m: reachM })}</span>
        {p.from && <span>{t('events.tip.crewsFrom', { name: p.from.name })}</span>}
        <em>{t('events.tip.click')}</em>
      </div>
    );
  }
  if (hover.kind === 'exit') {
    const x = hover.data as EventExitLoad;
    return (
      <div className="events__tip" style={style} aria-hidden>
        <strong>{x.name}</strong>
        <span><b data-los="F">{t('events.tip.exitOver', { pct: Math.round(x.marginPct) })}</b></span>
        <span>{t('events.tip.exitFlow', { inflow: x.inflowPerSec, w: x.widthM, cap: x.capacityPersonsPerSec })}</span>
      </div>
    );
  }
  return null;
}

function Finding({ f }: { f: EventFinding }) {
  const Icon = FINDING_ICON[f.key] ?? (f.key.startsWith('choke') ? Footprints : Lightbulb);
  return (
    <li className="events__finding" data-tone={f.tone}>
      <Icon aria-hidden />
      <div>
        <strong>{f.title}</strong>
        {f.at && <time>{clock(f.at)} GST</time>}
        <p>{f.detail}</p>
        {f.suggest && <p className="events__suggest"><Lightbulb aria-hidden /> {f.suggest}</p>}
      </div>
    </li>
  );
}
