/**
 * The edge devices on the live map — at GITEX, the stand laptop playing an edge camera
 * (server services/edge.js). One chip per device camera: online or not, how many people its AI
 * sees, how many are down and for how long. A click flies the map to the stand.
 *
 * Hidden when no device is registered, so a console without one looks exactly as before.
 */

import { Cctv } from 'lucide-react';
import type { Map as MapLibre } from 'maplibre-gl';
import { t } from '../../../lib/i18n';
import { useEdgeDevices } from '../../../lib/stores/live';
import { pauseDirector } from '../../../lib/stores/director';

export function EdgeChip({ map }: { map: () => MapLibre | null | undefined }) {
  const devices = useEdgeDevices();
  const cams = devices.flatMap((d) => d.cameras.map((c) => ({ d, c })));
  if (!cams.length) return null;
  return (
    <>
      {cams.map(({ d, c }) => {
        const down = c.peopleDown ?? 0;
        const longest = c.persons.filter((p) => p.down).reduce((m, p) => Math.max(m, p.stillSec ?? 0), 0);
        const go = () => {
          pauseDirector();
          map()?.flyTo({ center: [c.place.lng, c.place.lat], zoom: 15.5, duration: 1600, essential: true });
        };
        return (
          <button key={c.cameraId} type="button" title={`${c.place.name} — ${t('edge.badge.goTo')}`} onClick={go}
                  className={`edgechip${d.online ? '' : ' is-offline'}${down > 0 ? ' is-down' : ''}`}>
            <Cctv aria-hidden />
            <span className="edgechip__name">{t('edge.badge.title')}</span>
            <span className={`edgechip__state${d.online ? ' is-on' : ''}`}><i aria-hidden />{t(d.online ? 'edge.badge.online' : 'edge.badge.offline')}</span>
            {d.online && (
              <>
                <span className="edgechip__num">{t('edge.badge.inView')} <b>{c.peopleInView ?? '—'}</b></span>
                <span className="edgechip__num">{t('edge.badge.down')} <b>{down}</b>{down > 0 && longest > 0 && <> · {t('edge.badge.still', { n: Math.floor(longest) })}</>}</span>
                {c.fps != null && <span className="edgechip__sub">{t('edge.badge.fps', { fps: Math.round(c.fps) })}</span>}
                {/* Alerts or clips still on the device: a slow or broken link at the venue. */}
                {(d.link?.queued ?? 0) > 0 && <span className="edgechip__queued">{t('edge.badge.queued', { n: d.link?.queued ?? 0 })}</span>}
              </>
            )}
          </button>
        );
      })}
    </>
  );
}
