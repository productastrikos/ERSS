/**
 * The CCTV feed that raised an incident, shown right on the map while the AI is deciding
 * — not only inside DetectionPanel's side dialog. Anchored at the camera that saw it
 * (same anchoring primitive as CameraPopup), auto-shown by the director the moment a new
 * incident starts weighing candidates, and gone the moment a job is sent — the map should
 * not stay cluttered with a video feed through the rest of the response.
 *
 * Two or more at once (two emergencies in two places) cannot each stand on their camera:
 * two places a few kilometres apart are a few centimetres apart on screen, and the cards land
 * on top of each other. They dock side by side along the bottom of the map instead
 * (`CctvFeedWall`), each named with its place, while the map frames both sites above them.
 */

import { useEffect, useState, type RefObject } from 'react';
import type { Map as MapLibreMap } from 'maplibre-gl';
import { Camera, X } from 'lucide-react';
import { t } from '../../../lib/i18n';
import { CctvFeed, Chip, EdgeFeed, SimulatedChip } from '../../ui';
import { feedOnce } from '../../ui/cctvOnce';
import { useNow } from '../../../lib/stores/now';
import { openDetection } from '../../../lib/stores/live';
import { MapPopup, PopupBody } from '../MapPopup';
import type { MapCanvasHandle } from '../MapCanvas';
import type { Detection } from '../../../lib/types';

const primaryOf = (d: Detection) => d.cameras.find((c) => c.primary) ?? d.cameras[0];

export function IncidentCctvPopup({ mapRef, detection, onClose }: {
  mapRef: RefObject<MapCanvasHandle | null>; detection: Detection; onClose: () => void;
}) {
  // The ref isn't guaranteed populated yet the first time this can render (a fresh
  // detection can arrive before MapCanvas has mounted); poll it from an effect rather
  // than reading `.current` during render.
  const [map, setMap] = useState<MapLibreMap | null>(null);
  useEffect(() => {
    let raf = 0;
    const check = () => {
      const m = mapRef.current?.map() ?? null;
      if (m) setMap(m);
      else raf = requestAnimationFrame(check);
    };
    check();
    return () => cancelAnimationFrame(raf);
  }, [mapRef]);

  const cam = primaryOf(detection);
  if (!map || !cam) return null;
  return (
    <MapPopup map={map} lngLat={[cam.lng, cam.lat]} onClose={onClose}>
      <FeedBody detection={detection} />
    </MapPopup>
  );
}

/** Several feeds at once, docked side by side at the foot of the map. */
export function CctvFeedWall({ detections, onClose }: { detections: Detection[]; onClose: (id: string) => void }) {
  return (
    <div className="cctv-wall" role="region" aria-label={t('map.layer.cameras')}>
      {detections.map((d) => (
        <div key={d.id} className="cctv-wall__card map-popup__card">
          <button type="button" className="map-popup__close" aria-label={t('common.close')} onClick={() => onClose(d.id)}>
            <X aria-hidden />
          </button>
          <FeedBody detection={d} />
        </div>
      ))}
    </div>
  );
}

function FeedBody({ detection }: { detection: Detection }) {
  const cam = primaryOf(detection);
  if (!cam) return null;
  return (
    <PopupBody
      eyebrow={<><Camera aria-hidden /> {t('map.layer.cameras')} · {cam.name}</>}
      title={detection.place.name}
      chips={detection.edge ? <Chip tone="success" title={t('edge.chipTitle')}>{t('edge.chip')}</Chip> : <SimulatedChip />}
    >
      {detection.edge
        ? <EdgeFeed className="map-popup__media" d={detection} />
        : <CctvFeed className="map-popup__media" src={cam.clipUrl} label={cam.name} once={feedOnce(detection, cam)} />}
      {detection.hold && <HoldStatus d={detection} />}
    </PopupBody>
  );
}

/**
 * Under a person-down feed: what the camera's AI is doing with what the room is watching —
 * the fall seen, the seconds of stillness being counted, then the alarm. The detection panel
 * has the full evidence; this is the line the room reads off the map.
 */
function HoldStatus({ d }: { d: Detection }) {
  const now = useNow();
  const total = d.hold?.stillSec ?? 10;
  const n = d.stage === 'still' && d.stageAt && !d.cancelled ? Math.min(total, Math.max(0, Math.floor((now - Date.parse(d.stageAt)) / 1000))) : null;
  const label = d.cancelled ? t('cctv.hold.cancelled')
    : d.stage === 'sensor' ? t('cctv.hold.sensor')
    : d.stage === 'still' ? t('cctv.hold.still', { n: n ?? 0, total })
      : d.stage === 'incident' && d.incidentRef ? t('cctv.hold.incident', { ref: d.incidentRef })
        : t('cctv.hold.confirming', { total });
  return (
    <button type="button" className={`map-popup__hold is-${d.cancelled ? 'cancelled' : d.stage ?? 'sensor'}`} onClick={() => openDetection(d.id)}>
      <span>{label}</span>
      {n != null && <i aria-hidden><b style={{ width: `${(100 * n) / total}%` }} /></i>}
    </button>
  );
}
