/**
 * One major incident, in one panel: the picture a duty officer asks for when several things
 * happen at once. What happened, who is going to each of them, which hospitals are taking
 * whom, and what Civil Defence and the Police are doing.
 *
 * Each incident remains its own record, one click away, with its own AI log. This is the view
 * across them, and nothing on it is typed in: it is all read from the same assignments and
 * partner alerts every other screen reads.
 */

import { Ambulance, Building2, ChevronRight, Flame, Hospital, MapPin, Shield, Siren, Wrench } from 'lucide-react';
import { t } from '../../lib/i18n';
import { duration, durationUnit } from '../../lib/format';
import { openDetail } from '../../lib/stores/detail';
import { useNow } from '../../lib/stores/now';
import { useCluster, useEnsureClusters } from '../../lib/stores/partners';
import type { MajorIncident } from '../../lib/types';
import { Chip, SimulatedChip, Skeleton } from '../../shared/ui';
import './cluster.scss';

const withUnit = (sec: number) => `${duration(sec)} ${durationUnit(sec)}`;

const AMBULANCE_STATE: Record<string, string> = {
  offered: 'mi.amb.offered', acknowledged: 'mi.amb.acknowledged', enroute: 'mi.amb.enroute', onscene: 'mi.amb.onscene',
  transporting: 'mi.amb.transporting', at_hospital: 'mi.amb.atHospital', resolved_on_scene: 'mi.amb.resolved', cleared: 'mi.amb.cleared',
};

export function ClusterDetail({ clusterRef }: { clusterRef: string }) {
  useEnsureClusters();
  const c = useCluster(clusterRef);
  if (!c) return <div className="dtl__loading"><Skeleton height={90} /><Skeleton height={240} /></div>;
  return <Loaded c={c} />;
}

function Loaded({ c }: { c: MajorIncident }) {
  const now = useNow();
  const major = c.level === 'major';
  const elapsed = Math.max(0, Math.round((now - Date.parse(c.declaredAt)) / 1000));
  const hospitalCount = c.hospitals.length;

  return (
    <div className="dtl-inc mi">
      <header className="dtl-inc__head">
        <div className="dtl-inc__title">
          <Siren aria-hidden className="mi__icon" />
          <h3>{t(major ? 'mi.title.major' : 'mi.title.linked')}</h3>
          {c.closedAt && <Chip tone="neutral">{t('detail.inc.closed')}</Chip>}
        </div>
        <div className="dtl-inc__where"><MapPin aria-hidden /> {c.incidents[0]?.place ?? '—'}</div>
        <div className="dtl-inc__chips">
          <Chip tone="danger">{c.ref}</Chip>
          <Chip tone="neutral">{t('mi.spread', { m: c.spreadM })}</Chip>
          {!c.closedAt && <Chip tone="neutral">{t('mi.running', { time: withUnit(elapsed) })}</Chip>}
          <SimulatedChip />
        </div>
      </header>

      <div className="mi__tiles" role="group" aria-label={t('mi.summary')}>
        <Tile n={c.incidentCount} label={t('mi.tile.incidents')} />
        <Tile n={c.patients} label={t('mi.tile.patients')} />
        <Tile n={c.ambulancesActive} label={t('mi.tile.ambulances')} />
        <Tile n={hospitalCount} label={t('mi.tile.hospitals')} />
      </div>

      <section className="dtl-sec">
        <h4 className="dtl-sec__title"><Ambulance aria-hidden /> {t('mi.sec.incidents')}</h4>
        <ul className="mi__incidents">
          {c.incidents.map((i) => (
            <li key={i.ref}>
              <button type="button" className="mi__incident" onClick={() => openDetail({ kind: 'incident', ref: i.ref })}>
                <span className={`prio prio--${i.priority}`}>{i.priority}</span>
                <span className="mi__incident-body">
                  <strong>{i.kindLabel} <small>{i.patients === 1 ? t('mi.patientOne') : t('mi.patients', { n: i.patients })}</small></strong>
                  <span className="mi__complaint">{i.complaint}</span>
                  {i.ambulances.length === 0 && <span className="mi__crew is-waiting">{t('mi.noCrew')}</span>}
                  {i.ambulances.map((a) => {
                    const eta = a.state === 'enroute' && a.live?.etaSec != null ? a.live.etaSec
                      : a.state === 'transporting' && a.live?.etaSec != null ? a.live.etaSec : null;
                    return (
                      <span key={a.ref} className="mi__crew">
                        <Ambulance aria-hidden />
                        <b>{a.callsign}</b> <small>{a.kind}</small>
                        <span>· {t(AMBULANCE_STATE[a.state] ?? 'mi.amb.enroute')}</span>
                        {a.hospital && <span>· {a.hospital.name}</span>}
                        {eta != null && <span className="mi__eta">{withUnit(eta)}</span>}
                      </span>
                    );
                  })}
                </span>
                <ChevronRight aria-hidden className="mi__chevron" />
              </button>
            </li>
          ))}
        </ul>
      </section>

      <section className="dtl-sec">
        <h4 className="dtl-sec__title"><Hospital aria-hidden /> {t('mi.sec.hospitals')}</h4>
        <p className="dtl-sec__lede">{t('mi.hospitalsLede')}</p>
        {c.hospitals.length === 0 && <p className="dtl-sec__note">{t('mi.hospitalsNone')}</p>}
        <ul className="mi__rows">
          {c.hospitals.map((h) => (
            <li key={h.ref}>
              <Building2 aria-hidden />
              <span className="mi__row-main">
                <b>{h.name}</b>
                <small>
                  {h.inbound === 1 ? t('mi.hospital.inboundOne') : h.inbound > 1 ? t('mi.hospital.inbound', { n: h.inbound }) : t('mi.hospital.expected', { n: h.expected })}
                  {h.edLoadPct != null && ` · ${t('mi.hospital.load', { pct: h.edLoadPct })}`}
                </small>
              </span>
              {h.acknowledged > 0
                ? <Chip tone="success">{h.bays[0] ?? t('mi.hospital.ready')}</Chip>
                : <Chip tone="neutral">{t(h.inbound > 0 ? 'mi.hospital.awaiting' : 'mi.hospital.headsUp')}</Chip>}
            </li>
          ))}
        </ul>
      </section>

      <section className="dtl-sec">
        <h4 className="dtl-sec__title"><Shield aria-hidden /> {t('mi.sec.agencies')}</h4>
        {c.agencies.length === 0 && <p className="dtl-sec__note">{t('mi.agenciesNone')}</p>}
        <ul className="mi__rows">
          {c.agencies.map((a) => (
            <li key={a.ref}>
              {a.party === 'POLICE' ? <Shield aria-hidden className="is-police" /> : a.unitKind === 'RESCUE' ? <Wrench aria-hidden className="is-fire" /> : <Flame aria-hidden className="is-fire" />}
              <span className="mi__row-main">
                <b>{a.partyName}{a.callsign ? ` · ${a.callsign}` : ''}</b>
                <small>{a.post ?? ''}{a.simulated ? ` · ${t('common.simulated')}` : ''}</small>
              </span>
              <Chip tone={a.state === 'alerted' ? 'warning' : a.state === 'onscene' || a.state === 'controlled' ? 'success' : a.state === 'stood_down' ? 'neutral' : 'accent'}>
                {t(`partner.state.${a.state}`)}
              </Chip>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

function Tile({ n, label }: { n: number; label: string }) {
  return (
    <div className="mi__tile">
      <strong>{n}</strong>
      <span>{label}</span>
    </div>
  );
}
