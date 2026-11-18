/**
 * Who else has been told about this incident, and what they said — the hospital, Civil Defence
 * and the Police, read from the same record their apps work from. A dispatcher never has to
 * ring anyone to find out whether the fire engine is on its way.
 */

import { useEffect, useState } from 'react';
import { Building2, Flame, Shield, Wrench } from 'lucide-react';
import { api } from '../../lib/api';
import { t } from '../../lib/i18n';
import { onSocket } from '../../lib/socket';
import type { PartnerAlert } from '../../lib/types';
import { Chip } from '../../shared/ui';
import './cluster.scss';

export function PartnerCard({ incidentRef }: { incidentRef: string }) {
  const [alerts, setAlerts] = useState<PartnerAlert[]>([]);

  useEffect(() => {
    let live = true;
    const load = () => api.partner.forIncident(incidentRef).then((rows) => { if (live) setAlerts(rows); }).catch(() => { /* a role without access sees nothing */ });
    void load();
    const off = onSocket('partner:update', (p) => { if (p.incidentRef === incidentRef) void load(); });
    return () => { live = false; off(); };
  }, [incidentRef]);

  if (!alerts.length) return null;

  return (
    <section className="dtl-sec">
      <h4 className="dtl-sec__title"><Shield aria-hidden /> {t('partner.card.title')}</h4>
      <ul className="mi__rows">
        {alerts.map((a) => {
          const hospital = a.party === 'HOSPITAL';
          return (
            <li key={a.ref}>
              {hospital ? <Building2 aria-hidden />
                : a.party === 'POLICE' ? <Shield aria-hidden className="is-police" />
                  : a.unit?.kind === 'RESCUE' ? <Wrench aria-hidden className="is-fire" /> : <Flame aria-hidden className="is-fire" />}
              <span className="mi__row-main">
                <b>{hospital ? a.hospital?.name : `${a.partyName}${a.unit ? ` · ${a.unit.callsign}` : ''}`}</b>
                <small>
                  {a.payload?.bay ?? (hospital ? (a.payload?.standDownReason ?? a.payload?.why ?? '') : a.payload?.why?.[0] ?? '')}
                  {a.simulated ? ` · ${t('common.simulated')}` : ''}
                </small>
              </span>
              <Chip tone={a.state === 'alerted' || a.state === 'heads_up' ? 'warning' : a.live ? 'accent' : 'neutral'}>
                {t(`partner.state.${a.state}`)}
              </Chip>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
