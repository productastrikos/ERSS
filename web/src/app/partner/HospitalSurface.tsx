/**
 * The hospital app — one emergency department's view of what is coming to it.
 *
 * Only the department the AI chose hears about a patient: the server sends to that hospital's
 * room and reads this board by the account's own hospital, so nothing here filters anybody
 * else's alerts out. It hears twice:
 *
 *   HEADS-UP   the moment a camera raises a serious incident and this department is the
 *              likely destination. Provisional, and it says so.
 *   PRE-ALERT  the crew has left for here: ETA, patient, wearable trend, what to have ready.
 *              A full-screen alert, answered with a bay, which the crew and the console see.
 *
 * It also tells the platform something back. Going on diversion takes this department out of
 * the AI's hospital ranking at once, with no phone call to anyone.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Activity, AlertTriangle, BedDouble, Building2, Check, Clock, Hospital, MapPin, Menu, Minus, Plus, Siren, Stethoscope, Users } from 'lucide-react';
import { api, ApiError } from '../../lib/api';
import { t } from '../../lib/i18n';
import { kindText } from '../../lib/feedText';
import { connectSocket, disconnectSocket, onResync, onSocket } from '../../lib/socket';
import { tone } from '../../lib/sound';
import { useNow } from '../../lib/stores/now';
import { loadBootstrap, signOut, useSession } from '../../lib/stores/session';
import { toast } from '../../lib/stores/toast';
import type { HospitalBoard, PartnerAlert } from '../../lib/types';
import { Button, Card, Chip, EmptyState, ErrorState, SimulatedChip, Skeleton } from '../../shared/ui';
import { UaePassVerified } from '../../shared/uaepass/UaePassSignIn';
import { AppearanceSetting, LanguageSetting, LiveBadge, MobileLogoBand, ThemeToggle } from '../common/MobileChrome';
import { TrackMap, type TrackUnit } from '../TrackMap';
import { hospitalAlertMap, hospitalMap } from '../mobileMap';
import { mmss, placeLine } from './format';
import { ClusterBanner, StateChip, TabButton } from './shared';
import './partner.scss';

type Tab = 'incoming' | 'capacity' | 'history' | 'more';

const BAYS = ['Resus 1', 'Resus 2', 'Resus 3', 'Majors 1', 'Majors 2'];

export function HospitalSurface() {
  const { user } = useSession();
  const [tab, setTab] = useState<Tab>('incoming');
  const [board, setBoard] = useState<HospitalBoard | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Refs and states already seen, so only news makes a sound. */
  const heard = useRef(new Set<string>());
  const first = useRef(true);

  const load = useCallback(async () => {
    try {
      const b = await api.hospital.board();
      setBoard(b);
      setError(null);
      const fresh = b.alerts.filter((a) => !heard.current.has(`${a.ref}:${a.state}`) && (a.state === 'heads_up' || a.state === 'prealerted'));
      for (const a of b.alerts) heard.current.add(`${a.ref}:${a.state}`);
      if (fresh.length && !first.current) {
        tone(fresh.some((a) => a.state === 'prealerted') ? 'critical' : 'warning');
        navigator.vibrate?.([120, 60, 120]);
      }
      first.current = false;
    } catch (e) {
      setError((e as ApiError).message);
    }
  }, []);

  useEffect(() => {
    connectSocket();
    const opening = window.setTimeout(() => { void load(); }, 0);
    const offs = [
      onSocket('partner:update', () => { void load(); }),
      onSocket('hospital:prealert', () => { void load(); }),
      onSocket('sim:reset', () => { heard.current.clear(); void load(); }),
      onResync(() => { void load(); }),
    ];
    // ETAs and the ambulance's position move between pings.
    const every = window.setInterval(() => { void load(); }, 4000);
    return () => { window.clearTimeout(opening); for (const off of offs) off(); window.clearInterval(every); disconnectSocket(); };
  }, [load]);

  const urgent = useMemo(() => board?.alerts.find((a) => a.state === 'prealerted' && !a.acknowledgedAt) ?? null, [board]);

  const live = board?.alerts ?? [];
  const inbound = live.filter((a) => a.state !== 'heads_up').length;
  // Which ambulance's map is showing: the next to arrive, unless a person chose another.
  const [chosenMap, setChosenMap] = useState<string | null>(null);
  const onTheRoad = live.filter((a) => a.state !== 'heads_up' && a.state !== 'arrived');
  const shownMap = onTheRoad.find((a) => a.ref === chosenMap)?.ref ?? onTheRoad[0]?.ref ?? null;

  return (
    <>
      {urgent && board && <PrealertTakeover key={urgent.ref} alert={urgent} hospital={board} onDone={load} />}
      <div className="m-shell">
        <MobileLogoBand />
        <header className="m-topbar">
          <Hospital aria-hidden className="p-topbar__icon" />
          <div>
            <div className="m-topbar__id">{board?.hospital.name ?? user?.hospitalName ?? t('partner.hospital.title')}</div>
            <div className="m-topbar__status">{t('partner.hospital.subtitle')}</div>
          </div>
          <div className="m-topbar__spacer" />
          <LiveBadge />
          <ThemeToggle />
        </header>

        <main className="m-content">
          {error && !board && <ErrorState body={error} onRetry={() => void load()} />}
          {!board && !error && <Skeleton height={180} />}

          {board && tab === 'incoming' && (
            <>
              <CapacityStrip board={board} inbound={inbound} onOpen={() => setTab('capacity')} />
              <ClusterBanner alerts={live} />
              {live.length === 0 && (
                <Card>
                  <EmptyState icon={<Stethoscope aria-hidden />} title={t('partner.hospital.empty')} body={t('partner.hospital.emptyBody')} />
                </Card>
              )}
              {[...live].sort(byEta).map((a) => (
                <AlertCard key={a.ref} alert={a} hospital={board} onDone={load}
                           showMap={a.ref === shownMap} onShowMap={() => setChosenMap(a.ref)} />
              ))}
            </>
          )}

          {board && tab === 'capacity' && <CapacityTab board={board} onChange={setBoard} />}
          {board && tab === 'history' && <HistoryTab board={board} />}
          {tab === 'more' && <MoreTab onRebind={load} />}
        </main>

        <nav className="m-tabs" aria-label={t('partner.sections')}>
          <TabButton current={tab} value="incoming" onSelect={setTab} icon={Siren} label={t('partner.hospital.tab.incoming')} badge={live.length > 0} />
          <TabButton current={tab} value="capacity" onSelect={setTab} icon={BedDouble} label={t('partner.hospital.tab.capacity')} />
          <TabButton current={tab} value="history" onSelect={setTab} icon={Clock} label={t('partner.tab.history')} />
          <TabButton current={tab} value="more" onSelect={setTab} icon={Menu} label={t('partner.tab.more')} />
        </nav>
      </div>
    </>
  );
}

const etaOf = (a: PartnerAlert, now: number): number | null => {
  if (a.state === 'arrived') return null;
  if (a.liveDrive?.etaSec != null) return a.liveDrive.etaSec;
  if (a.payload?.etaAt) return Math.max(0, Math.round((Date.parse(a.payload.etaAt) - now) / 1000));
  return null;
};
const byEta = (a: PartnerAlert, b: PartnerAlert) => (a.state === 'heads_up' ? 1 : 0) - (b.state === 'heads_up' ? 1 : 0)
  || (a.priority ?? '').localeCompare(b.priority ?? '');

// ── The takeover ─────────────────────────────────────────────────────────────

function PrealertTakeover({ alert: a, hospital, onDone }: { alert: PartnerAlert; hospital: HospitalBoard; onDone: () => Promise<void> | void }) {
  const now = useNow();
  const unit: TrackUnit | null = a.ambulance?.lng != null && a.ambulance.lat != null ? {
    ref: a.ambulance.ref, callsign: a.ambulance.callsign, kind: a.ambulance.kind, status: a.ambulance.status,
    lng: a.ambulance.lng, lat: a.ambulance.lat, heading: a.ambulance.heading ?? null,
  } : null;
  const [hLng, hLat] = hospital.hospital.position;
  const [bay, setBay] = useState<string>(a.priority === 'P1' ? BAYS[0] : BAYS[3]);
  const [busy, setBusy] = useState(false);
  const eta = etaOf(a, now);

  const answer = async () => {
    setBusy(true);
    try {
      await api.hospital.acknowledge(a.ref, bay);
      await onDone();
    } catch (e) {
      toast({ level: 'danger', title: t('common.error'), body: (e as ApiError).message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="m-offer p-takeover">
      <div className="m-offer__prio">{a.priority} · {t('partner.hospital.incoming')}</div>
      <div className="m-offer__kind">{kindText(a.kind, a.kindLabel)}</div>

      <div className="p-eta" aria-live="polite">
        <span>{t('partner.hospital.etaLabel')}</span>
        <strong>{eta != null ? mmss(eta) : '—'}</strong>
        <small>{a.payload?.unit ?? a.ambulance?.callsign ?? ''}</small>
      </div>

      <div className="m-offer__map p-takeover__map">
        <TrackMap view={hospitalAlertMap} target={null} unit={unit} route={a.path ?? null} leg="hospital" priority={a.priority}
                  hospital={{ ref: hospital.hospital.ref, name: hospital.hospital.name, lng: hLng, lat: hLat }}
                  fitKey={`prealert:${a.ref}:${unit ? 'u' : ''}`} />
      </div>

      <dl className="m-kv p-brief">
        <div><dt>{t('partner.hospital.patient')}</dt><dd>{a.payload?.patient ?? a.complaint}</dd></div>
        {a.payload?.vitals && <div><dt>{t('partner.hospital.wearable')}</dt><dd>{a.payload.vitals}</dd></div>}
        {a.payload?.crewLead && <div><dt>{t('partner.hospital.crewLead')}</dt><dd>{a.payload.crewLead}</dd></div>}
      </dl>

      <div className="p-ready">
        <span>{t('partner.hospital.haveReady')}</span>
        <ul>{(a.payload?.ready ?? []).map((r) => <li key={r}><Check aria-hidden /> {r}</li>)}</ul>
      </div>

      <div className="m-offer__actions">
        <div className="p-bays" role="radiogroup" aria-label={t('partner.hospital.assignBay')}>
          {BAYS.map((b) => (
            <button key={b} type="button" role="radio" aria-checked={bay === b} onClick={() => setBay(b)}>{b}</button>
          ))}
        </div>
        <Button variant="primary" loading={busy} onClick={() => void answer()}>
          {t('partner.hospital.acknowledge', { bay })}
        </Button>
      </div>
    </div>
  );
}

// ── Cards ────────────────────────────────────────────────────────────────────

function AlertCard({ alert: a, hospital, onDone, showMap, onShowMap }: {
  alert: PartnerAlert; hospital: HospitalBoard; onDone: () => Promise<void> | void; showMap: boolean; onShowMap: () => void;
}) {
  const now = useNow();
  const [busy, setBusy] = useState(false);
  const heads = a.state === 'heads_up';
  const eta = etaOf(a, now);
  const ready = a.payload?.ready ?? [];

  const unit: TrackUnit | null = a.ambulance?.lng != null && a.ambulance.lat != null ? {
    ref: a.ambulance.ref, callsign: a.ambulance.callsign, kind: a.ambulance.kind, status: a.ambulance.status,
    lng: a.ambulance.lng, lat: a.ambulance.lat, heading: a.ambulance.heading ?? null,
  } : null;
  const [hLng, hLat] = hospital.hospital.position;

  const noted = async () => {
    setBusy(true);
    try {
      await api.hospital.acknowledge(a.ref);
      await onDone();
    } catch (e) {
      toast({ level: 'danger', title: t('common.error'), body: (e as ApiError).message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <article className={`p-card ${heads ? 'p-card--heads' : 'p-card--inbound'}`} data-priority={a.priority}>
      <header className="p-card__head">
        <span className={`prio prio--${a.priority}`}>{a.priority}</span>
        <h3>{kindText(a.kind, a.kindLabel)}</h3>
        <StateChip state={a.state} />
      </header>

      {heads ? (
        <p className="p-card__line">
          <AlertTriangle aria-hidden /> {a.patients === 1 ? t('partner.hospital.headsUpOne') : t('partner.hospital.headsUpLine', { n: a.patients })}
        </p>
      ) : (
        <div className="p-card__eta">
          {a.state === 'arrived' ? <strong>{t('partner.hospital.atDoor')}</strong> : <strong>{eta != null ? mmss(eta) : '—'}</strong>}
          <span>{a.payload?.unit ?? a.ambulance?.callsign ?? ''}{a.payload?.bay ? ` · ${a.payload.bay}` : ''}</span>
        </div>
      )}

      <p className="p-card__complaint">{a.payload?.patient ?? a.complaint}</p>
      <p className="p-card__place">{placeLine(a)}</p>
      {a.payload?.vitals && <p className="p-card__vitals"><Activity aria-hidden /> {a.payload.vitals}</p>}

      {ready.length > 0 && (
        <ul className="p-chips">{ready.map((r) => <li key={r}>{r}</li>)}</ul>
      )}

      {!heads && unit && a.state !== 'arrived' && (showMap ? (
        <div className="p-card__map">
          <TrackMap view={hospitalMap} target={null} unit={unit} route={a.path ?? null} leg="hospital" priority={a.priority}
                    hospital={{ ref: hospital.hospital.ref, name: hospital.hospital.name, lng: hLng, lat: hLat }}
                    fitKey={`hospital:${a.ref}`} />
        </div>
      ) : (
        <button type="button" className="p-card__show-map" onClick={onShowMap}><MapPin aria-hidden /> {t('partner.showMap')}</button>
      ))}

      {heads && (
        a.acknowledgedAt
          ? <p className="p-card__done"><Check aria-hidden /> {t('partner.hospital.noted')}</p>
          : <Button variant="secondary" block loading={busy} onClick={() => void noted()}>{t('partner.hospital.note')}</Button>
      )}
      {a.simulated && <SimulatedChip />}
    </article>
  );
}

function CapacityStrip({ board, inbound, onOpen }: { board: HospitalBoard; inbound: number; onOpen: () => void }) {
  const { hospital: h } = board;
  const pct = h.edBeds ? Math.round((h.edOccupied / h.edBeds) * 100) : 0;
  return (
    <button type="button" className="p-strip" onClick={onOpen}>
      <span><b>{h.edOccupied}/{h.edBeds}</b> {t('partner.hospital.beds')}</span>
      <span className="p-strip__bar" aria-hidden><i style={{ width: `${Math.min(100, pct)}%` }} data-tone={pct >= 90 ? 'bad' : pct >= 75 ? 'warn' : 'good'} /></span>
      <span><b>{inbound}</b> {t('partner.hospital.inboundShort')}</span>
      {h.onDiversion && <Chip tone="danger">{t('partner.hospital.onDiversion')}</Chip>}
    </button>
  );
}

function CapacityTab({ board, onChange }: { board: HospitalBoard; onChange: (b: HospitalBoard) => void }) {
  const { hospital: h } = board;
  const [busy, setBusy] = useState(false);
  const save = async (patch: { onDiversion?: boolean; edOccupied?: number }) => {
    setBusy(true);
    try {
      onChange(await api.hospital.status(patch));
    } catch (e) {
      toast({ level: 'danger', title: t('common.error'), body: (e as ApiError).message });
    } finally {
      setBusy(false);
    }
  };
  const pct = h.edBeds ? Math.round((h.edOccupied / h.edBeds) * 100) : 0;
  return (
    <>
      <Card title={t('partner.hospital.capacityTitle')} subtitle={t('partner.hospital.capacityBody')}>
        <div className="p-capacity">
          <button type="button" aria-label={t('partner.hospital.fewer')} disabled={busy || h.edOccupied <= 0} onClick={() => void save({ edOccupied: h.edOccupied - 1 })}><Minus aria-hidden /></button>
          <div>
            <strong>{h.edOccupied}<small>/{h.edBeds}</small></strong>
            <span>{t('partner.hospital.bedsOccupied', { pct })}</span>
          </div>
          <button type="button" aria-label={t('partner.hospital.more')} disabled={busy || h.edOccupied >= h.edBeds} onClick={() => void save({ edOccupied: h.edOccupied + 1 })}><Plus aria-hidden /></button>
        </div>
      </Card>
      <Card title={t('partner.hospital.diversionTitle')} subtitle={t('partner.hospital.diversionBody')}>
        <Button variant={h.onDiversion ? 'primary' : 'secondary'} block loading={busy} onClick={() => void save({ onDiversion: !h.onDiversion })}>
          {t(h.onDiversion ? 'partner.hospital.diversionOff' : 'partner.hospital.diversionOn')}
        </Button>
      </Card>
      <Card title={t('partner.hospital.capabilities')}>
        <ul className="p-chips">{h.capabilities.map((c) => <li key={c}>{c.replace(/_/g, ' ')}</li>)}</ul>
      </Card>
    </>
  );
}

function HistoryTab({ board }: { board: HospitalBoard }) {
  if (!board.history.length) {
    return <Card><EmptyState icon={<Clock aria-hidden />} title={t('partner.history.empty')} body={t('partner.history.emptyBody')} /></Card>;
  }
  return (
    <Card title={t('partner.history.title')}>
      <ul className="p-history">
        {board.history.map((a) => (
          <li key={a.ref}>
            <span className={`prio prio--${a.priority}`}>{a.priority}</span>
            <span><b>{kindText(a.kind, a.kindLabel)}</b><small>{a.payload?.unit ?? placeLine(a)}{a.payload?.bay ? ` · ${a.payload.bay}` : ''}</small></span>
            <StateChip state={a.state} />
          </li>
        ))}
      </ul>
    </Card>
  );
}

/**
 * Trial build: which department this account answers for. The hospital the AI chooses depends
 * on the incident, and whoever is presenting needs to be looking at the right one.
 */
function MoreTab({ onRebind }: { onRebind: () => Promise<void> | void }) {
  const { user, boot } = useSession();
  const [options, setOptions] = useState<Array<{ ref: string; name: string; area: string | null }>>([]);
  const trial = boot?.poc?.enabled ?? false;

  useEffect(() => {
    if (!trial) return;
    api.hospital.options().then(setOptions).catch(() => { /* the setting simply does not appear */ });
  }, [trial]);

  const rebind = async (ref: string) => {
    try {
      await api.hospital.bind(ref);
      await loadBootstrap();
      // The socket joined the old department's room when it connected.
      disconnectSocket();
      connectSocket();
      await onRebind();
    } catch (e) {
      toast({ level: 'danger', title: t('common.error'), body: (e as ApiError).message });
    }
  };

  return (
    <Card title={t('partner.tab.more')}>
      <div className="p-more">
        <div className="p-more__who">
          <Users aria-hidden />
          <span><b>{user?.name}</b><small>{user?.roleLabel} · {user?.ref}</small></span>
        </div>
        <UaePassVerified method={user?.authMethod} />
        <AppearanceSetting />
        <LanguageSetting />
        {trial && options.length > 0 && (
          <label className="p-more__field">
            <span><Building2 aria-hidden /> {t('partner.hospital.bind')}</span>
            <select value={user?.hospitalRef ?? ''} onChange={(e) => void rebind(e.target.value)}>
              {options.map((o) => <option key={o.ref} value={o.ref}>{o.name}</option>)}
            </select>
          </label>
        )}
        <Button variant="secondary" size="lg" block onClick={() => void signOut()}>{t('auth.signOut')}</Button>
      </div>
    </Card>
  );
}
