/**
 * The Civil Defence and Police app — one surface, chosen by the account's agency.
 *
 * An alert arrives the moment the correlation engine says the incident needs them, not when
 * somebody gets round to phoning, and it arrives with its reasons: what happened, why this
 * agency, the wind for a fire, who lives within 500 m, and which ambulances are already going.
 *
 * Each step they press is a step the console, the ambulance crew and the other agency can see:
 * acknowledged, en route, on scene, under control, stood down. Nobody has to ring round to
 * find out whether the fire engine has left.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Ambulance, Building2, Check, Clock, Flame, MapPin, Menu, Navigation, Shield, ShieldAlert, Siren, Users, Wind, Wrench,
} from 'lucide-react';
import { api, ApiError } from '../../lib/api';
import { t, dateLocale } from '../../lib/i18n';
import { kindText } from '../../lib/feedText';
import { connectSocket, disconnectSocket, onResync, onSocket } from '../../lib/socket';
import { tone } from '../../lib/sound';
import { signOut, useSession } from '../../lib/stores/session';
import { toast } from '../../lib/stores/toast';
import type { AgencyBoard, PartnerAlert, PartnerStep, PartnerVehicle } from '../../lib/types';
import { Button, Card, Chip, EmptyState, ErrorState, SimulatedChip, Skeleton } from '../../shared/ui';
import { UaePassVerified } from '../../shared/uaepass/UaePassSignIn';
import { AppearanceSetting, LanguageSetting, LiveBadge, MobileLogoBand, ThemeToggle } from '../common/MobileChrome';
import { TrackMap, type TrackUnit } from '../TrackMap';
import { agencyAlertMap, agencyMap } from '../mobileMap';
import { mmss, placeLine } from './format';
import { ClusterBanner, StateChip, TabButton } from './shared';
import './partner.scss';

type Tab = 'alerts' | 'history' | 'more';

/** The next thing to press, by where the alert has got to. */
const NEXT: Record<string, { step: PartnerStep; label: string } | null> = {
  alerted: { step: 'acknowledge', label: 'partner.agency.acknowledge' },
  acknowledged: { step: 'enroute', label: 'partner.agency.turnOut' },
  enroute: null,
  onscene: { step: 'controlled', label: 'partner.agency.control' },
  controlled: { step: 'standdown', label: 'partner.agency.standDown' },
};

export function AgencySurface() {
  const { user } = useSession();
  const [tab, setTab] = useState<Tab>('alerts');
  const [board, setBoard] = useState<AgencyBoard | null>(null);
  const [vehicles, setVehicles] = useState<PartnerVehicle[]>([]);
  const [error, setError] = useState<string | null>(null);
  const heard = useRef(new Set<string>());
  const first = useRef(true);

  const load = useCallback(async () => {
    try {
      const b = await api.partner.board();
      setBoard(b);
      setError(null);
      const fresh = b.alerts.filter((a) => a.state === 'alerted' && !heard.current.has(a.ref));
      for (const a of b.alerts) heard.current.add(a.ref);
      if (fresh.length && !first.current) {
        tone('critical');
        navigator.vibrate?.([200, 80, 200]);
      }
      first.current = false;
    } catch (e) {
      setError((e as ApiError).message);
    }
  }, []);

  useEffect(() => {
    connectSocket();
    const opening = window.setTimeout(() => { void load(); }, 0);
    void api.partner.vehicles().then((r) => setVehicles(r.vehicles)).catch(() => { /* the stream fills it in */ });
    const offs = [
      onSocket('partner:update', () => { void load(); }),
      onSocket('partner:positions', ({ vehicles: next, withPaths }) => {
        setVehicles((cur) => {
          const mine = next.filter((v) => v.party === user?.agencyCode);
          if (withPaths) return mine;
          const paths = new Map(cur.map((v) => [v.alertRef, v.path]));
          return mine.map((v) => ({ ...v, path: paths.get(v.alertRef) ?? null }));
        });
      }),
      onSocket('sim:reset', () => { heard.current.clear(); setVehicles([]); void load(); }),
      onResync(() => { void load(); }),
    ];
    const every = window.setInterval(() => { void load(); }, 6000);
    return () => { window.clearTimeout(opening); for (const off of offs) off(); window.clearInterval(every); disconnectSocket(); };
  }, [load, user?.agencyCode]);

  const fire = user?.agencyCode === 'CIVIL_DEFENCE';
  const Icon = fire ? Flame : Shield;
  const live = useMemo(() => board?.alerts ?? [], [board]);
  const newest = live.find((a) => a.state === 'alerted') ?? null;
  // Which job's map is showing. The most recent one moving, unless a person chose another.
  const [chosenMap, setChosenMap] = useState<string | null>(null);
  const shownMap = live.find((a) => a.ref === chosenMap)?.ref
    ?? live.find((a) => a.state === 'enroute')?.ref ?? live[0]?.ref ?? null;

  return (
    <>
      {newest && <AlertTakeover key={newest.ref} alert={newest} fire={fire} onDone={load} />}
      <div className="m-shell" data-party={user?.agencyCode ?? undefined}>
        <MobileLogoBand />
        <header className="m-topbar">
          <Icon aria-hidden className="p-topbar__icon" />
          <div>
            <div className="m-topbar__id">{t(fire ? 'partner.agency.titleFire' : 'partner.agency.titlePolice')}</div>
            <div className="m-topbar__status">{user?.name}</div>
          </div>
          <div className="m-topbar__spacer" />
          <LiveBadge />
          <ThemeToggle />
        </header>

        <main className="m-content">
          {error && !board && <ErrorState body={error} onRetry={() => void load()} />}
          {!board && !error && <Skeleton height={180} />}

          {board && tab === 'alerts' && (
            <>
              <ClusterBanner alerts={live} />
              {live.length === 0 && (
                <Card>
                  <EmptyState icon={<Icon aria-hidden />} title={t('partner.agency.empty')} body={t('partner.agency.emptyBody')} />
                </Card>
              )}
              {live.map((a) => (
                <JobCard key={a.ref} alert={a} vehicle={vehicles.find((v) => v.alertRef === a.ref) ?? null} onDone={load}
                         showMap={a.ref === shownMap} onShowMap={() => setChosenMap(a.ref)} />
              ))}
            </>
          )}

          {board && tab === 'history' && (
            board.history.length === 0
              ? <Card><EmptyState icon={<Clock aria-hidden />} title={t('partner.history.empty')} body={t('partner.history.emptyBody')} /></Card>
              : (
                <Card title={t('partner.history.title')}>
                  <ul className="p-history">
                    {board.history.map((a) => (
                      <li key={a.ref}>
                        <span className={`prio prio--${a.priority}`}>{a.priority}</span>
                        <span><b>{kindText(a.kind, a.kindLabel)}</b><small>{a.unit?.callsign ?? ''}{a.unit ? ' · ' : ''}{placeLine(a)}</small></span>
                        <StateChip state={a.state} />
                      </li>
                    ))}
                  </ul>
                </Card>
              )
          )}

          {tab === 'more' && (
            <Card title={t('partner.tab.more')}>
              <div className="p-more">
                <div className="p-more__who">
                  <Users aria-hidden />
                  <span><b>{user?.name}</b><small>{user?.roleLabel} · {user?.ref}</small></span>
                </div>
                <UaePassVerified method={user?.authMethod} />
                <AppearanceSetting />
                <LanguageSetting />
                <Button variant="secondary" size="lg" block onClick={() => void signOut()}>{t('auth.signOut')}</Button>
              </div>
            </Card>
          )}
        </main>

        <nav className="m-tabs" aria-label={t('partner.sections')}>
          <TabButton current={tab} value="alerts" onSelect={setTab} icon={Siren} label={t('partner.agency.tab.alerts')} badge={live.length > 0} />
          <TabButton current={tab} value="history" onSelect={setTab} icon={Clock} label={t('partner.tab.history')} />
          <TabButton current={tab} value="more" onSelect={setTab} icon={Menu} label={t('partner.tab.more')} />
        </nav>
      </div>
    </>
  );
}

// ── The takeover ─────────────────────────────────────────────────────────────

function AlertTakeover({ alert: a, fire, onDone }: { alert: PartnerAlert; fire: boolean; onDone: () => Promise<void> | void }) {
  const [busy, setBusy] = useState(false);
  const scene = a.scene;
  const start = a.payload?.start;
  const nearest: TrackUnit | null = a.unit && start ? {
    ref: a.unit.ref, callsign: a.unit.callsign, kind: a.unit.kind, status: 'available', lng: start[0], lat: start[1], heading: null, agencyCode: a.party,
  } : null;
  const answer = async () => {
    setBusy(true);
    try {
      await api.partner.step(a.ref, 'acknowledge');
      await onDone();
    } catch (e) {
      toast({ level: 'danger', title: t('common.error'), body: (e as ApiError).message });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="m-offer p-takeover" data-party={fire ? 'fire' : 'police'}>
      <div className="m-offer__prio">{a.priority} · {t(fire ? 'partner.agency.alertFire' : 'partner.agency.alertPolice')}</div>
      <div className="m-offer__kind">{kindText(a.kind, a.kindLabel)}</div>

      <div className="m-offer__map p-takeover__map">
        <TrackMap view={agencyAlertMap} target={{ lng: a.position[0], lat: a.position[1] }} priority={a.priority}
                  unit={nearest} route={null} fitKey={`alert:${a.ref}`} />
      </div>

      <div className="m-offer__where">
        <div className="m-offer__place">{a.place}</div>
        {a.zoneName && <div className="m-offer__makani">{a.zoneName}</div>}
      </div>

      <dl className="m-kv p-brief">
        <div><dt>{t('partner.agency.why')}</dt><dd>{a.payload?.why?.[0] ?? a.partyName}</dd></div>
        <div><dt>{t('partner.agency.situation')}</dt><dd>{a.complaint}</dd></div>
        {scene && scene.ambulances.length > 0 && (
          <div><dt>{t('partner.agency.ambulances')}</dt><dd>{scene.ambulances.map((x) => x.callsign).join(', ')}</dd></div>
        )}
        {a.unit && <div><dt>{t('partner.agency.nearest')}</dt><dd>{a.unit.callsign}{a.unit.post ? ` · ${a.unit.post}` : ''}</dd></div>}
      </dl>

      {a.cluster && (
        <div className="m-offer__note">
          <ShieldAlert aria-hidden />
          {t('partner.banner', { ref: a.cluster.ref, n: a.cluster.incidents, patients: a.cluster.patients, m: a.cluster.spreadM })}
        </div>
      )}

      <div className="m-offer__actions">
        <Button variant="primary" loading={busy} onClick={() => void answer()}>{t('partner.agency.acknowledge')}</Button>
      </div>
    </div>
  );
}

// ── The job ──────────────────────────────────────────────────────────────────

function JobCard({ alert: a, vehicle, onDone, showMap, onShowMap }: {
  alert: PartnerAlert; vehicle: PartnerVehicle | null; onDone: () => Promise<void> | void; showMap: boolean; onShowMap: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const next = NEXT[a.state];
  const wind = a.payload?.wind;
  const people = a.payload?.population?.[0];
  const scene = a.scene;
  const Glyph = a.party === 'POLICE' ? Shield : a.unit?.kind === 'RESCUE' ? Wrench : Flame;

  const press = async (step: PartnerStep) => {
    setBusy(true);
    try {
      await api.partner.step(a.ref, step);
      await onDone();
    } catch (e) {
      toast({ level: 'danger', title: t('common.error'), body: (e as ApiError).message });
    } finally {
      setBusy(false);
    }
  };

  const unit: TrackUnit | null = vehicle ? {
    ref: vehicle.unitRef, callsign: vehicle.callsign, kind: vehicle.unitKind, status: 'responding',
    lng: vehicle.position[0], lat: vehicle.position[1], heading: vehicle.heading, agencyCode: vehicle.party,
  } : null;

  return (
    <article className="p-card p-card--job" data-priority={a.priority}>
      <header className="p-card__head">
        <span className={`prio prio--${a.priority}`}>{a.priority}</span>
        <h3>{kindText(a.kind, a.kindLabel)}</h3>
        <StateChip state={a.state} />
      </header>

      <p className="p-card__place">{placeLine(a)}</p>
      <p className="p-card__complaint">{a.complaint}</p>

      <div className="p-card__unit">
        <Glyph aria-hidden />
        <span><b>{a.unit?.callsign ?? a.partyName}</b><small>{a.unit?.post ?? ''}</small></span>
        {a.state === 'enroute' && (
          <span className="p-card__unit-eta">
            <Navigation aria-hidden />
            {vehicle?.etaSec != null ? mmss(vehicle.etaSec) : a.payload?.etaSec != null ? mmss(a.payload.etaSec) : '—'}
          </span>
        )}
      </div>

      {showMap ? (
        <div className="p-card__map">
          {/* Framed again when the vehicle first appears: until then there is only the scene. */}
          <TrackMap view={agencyMap} target={{ lng: a.position[0], lat: a.position[1] }} priority={a.priority}
                    unit={unit} route={vehicle?.path ?? null} fitKey={`agency:${a.ref}:${a.state}:${vehicle ? 'v' : ''}:${vehicle?.path ? 'p' : ''}`} />
        </div>
      ) : (
        <button type="button" className="p-card__show-map" onClick={onShowMap}><MapPin aria-hidden /> {t('partner.showMap')}</button>
      )}

      {a.payload?.why?.[0] && <p className="p-card__why"><ShieldAlert aria-hidden /> {a.payload.why[0]}</p>}

      <ul className="p-facts">
        {wind && (
          <li><Wind aria-hidden /> {t('partner.agency.wind', { from: Math.round(wind.fromDeg), kph: Math.round(wind.speedKph) })}</li>
        )}
        {people && (
          <li><Users aria-hidden /> {t('partner.agency.people', { n: people.estimate.toLocaleString(dateLocale()), m: people.radiusM })}</li>
        )}
        {(a.payload?.sensitive ?? []).slice(0, 2).map((s) => (
          <li key={s.name}><Building2 aria-hidden /> {s.label}: {s.name} · {s.distanceM} m</li>
        ))}
      </ul>

      {scene && (scene.ambulances.length > 0 || scene.partners.length > 1) && (
        <div className="p-scene">
          <span>{t('partner.agency.alsoComing')}</span>
          <ul>
            {scene.ambulances.map((x) => (
              <li key={x.ref}><Ambulance aria-hidden /> {x.callsign} <Chip tone="accent">{t(`mi.amb.${x.state === 'at_hospital' ? 'atHospital' : x.state === 'resolved_on_scene' ? 'resolved' : x.state}`)}</Chip></li>
            ))}
            {scene.partners.filter((p) => p.callsign !== a.unit?.callsign).map((p) => (
              <li key={`${p.party}:${p.callsign}`}>
                {p.party === 'POLICE' ? <Shield aria-hidden /> : <Flame aria-hidden />} {p.partyName}{p.callsign ? ` · ${p.callsign}` : ''}
                <Chip tone="neutral">{t(`partner.state.${p.state}`)}</Chip>
              </li>
            ))}
          </ul>
        </div>
      )}

      {a.simulated && <SimulatedChip />}

      {next && (
        <Button variant="primary" size="lg" block loading={busy} onClick={() => void press(next.step)}>
          <Check aria-hidden /> {t(next.label)}
        </Button>
      )}
      {a.state === 'enroute' && (
        <p className="p-card__driving"><Navigation aria-hidden /> {t('partner.agency.driving')}</p>
      )}
    </article>
  );
}
