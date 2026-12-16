/**
 * The feed of a detection an EDGE DEVICE raised — the GITEX stand camera (server
 * routes/ingest.js). Unlike a scripted detection there is no clip to play from the first
 * second: the device sends what it sees as it sees it.
 *
 *   while the person is down   the device's live preview (about a frame a second, its own
 *                              annotations burned in), so the room watches the stillness
 *                              being counted on the picture it is counted from
 *   once the clip arrives      the evidence clip: the event and nothing else, trimmed and
 *                              annotated on the device — looped, it ends on the person still
 *                              on the floor, so a loop never shows them getting up. Played in
 *                              ClipReplay: speed, frame step, the fall marker, zoom, expand
 *
 * A person can flip between the two. Without either, the snapshot the alert carried; without
 * that, the honest "no signal" of CctvFeed. Frames are shown whole (contain, never cropped):
 * the device draws its boxes and timers at the edges of the picture.
 */

import { useState } from 'react';
import { t, dateLocale } from '../../lib/i18n';
import { apiUrl } from '../../lib/api';
import { useNow } from '../../lib/stores/now';
import { useEdgeCamera } from '../../lib/stores/live';
import type { Detection } from '../../lib/types';
import { CctvFeed } from './CctvFeed';
import { ClipReplay } from './ClipReplay';

const gst = (ms: number) => new Date(ms).toLocaleTimeString(dateLocale(), { hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'Asia/Dubai' });

export function EdgeFeed({ d, className = '' }: { d: Detection; className?: string }) {
  const edge = d.edge;
  const live = useEdgeCamera(edge?.cameraId);
  const now = useNow();
  const [prefer, setPrefer] = useState<'clip' | 'live'>('clip');
  if (!edge) return null;

  const clipUrl = edge.clip?.status === 'received' ? apiUrl(edge.clip.url) : null;
  const quick = edge.clip?.quality === 'quick';
  const previewUrl = live?.device.online ? live.preview?.dataUrl ?? null : null;
  const snapshotUrl = apiUrl(edge.snapshotUrl);
  const mode: 'clip' | 'live' | 'snapshot' | 'none' = clipUrl && (prefer === 'clip' || !previewUrl) ? 'clip'
    : previewUrl ? 'live' : snapshotUrl ? 'snapshot' : 'none';

  if (mode === 'none') return <CctvFeed className={className} src={null} label={edge.cameraId} />;

  // The counters the device reports now, else the ones it sent with the alert.
  const inView = live?.camera.peopleInView ?? edge.people.inView ?? '—';
  const down = live?.camera.peopleDown ?? edge.people.down ?? 0;

  const overlays = (
    <>
      <span className={`cctv-once__tag${mode === 'clip' ? ' is-clip' : ''}`}>
        {mode === 'live' && <i aria-hidden />}
        {t(mode === 'clip' ? (quick ? 'edge.tag.quick' : 'edge.tag.clip') : mode === 'live' ? 'edge.tag.live' : 'edge.tag.snapshot')}
        {edge.demo && <b>{t('edge.demo.chip')}</b>}
      </span>
      <span className="cctv-once__clock">{gst(now)}</span>
      <span className="cctv-edge__counts">{t('edge.counts', { inView, down })}</span>
      {clipUrl && previewUrl && (
        <button type="button" className="cctv-edge__flip" onClick={() => setPrefer(mode === 'clip' ? 'live' : 'clip')}>
          {mode === 'clip' ? t('edge.showLive') : t('edge.showClip')}
        </button>
      )}
      {/* A slow link at the venue: a small clip came first, the full one is still uploading. */}
      {mode === 'clip' && quick && !previewUrl && (
        <span className="cctv-edge__pending">{t('edge.clipFullComing')}</span>
      )}
    </>
  );

  // The stored clip: replayed with speed, frame step, the fall marker and zoom (ClipReplay).
  if (mode === 'clip' && clipUrl) {
    return (
      <ClipReplay key={clipUrl} className={className} src={clipUrl} label={t('edge.tag.clip')}
                  startAt={edge.clip.startAt} endAt={edge.clip.endAt} fallAt={edge.fallAt}>
        {overlays}
      </ClipReplay>
    );
  }

  return (
    <div className={`cctv-feed cctv-once cctv-edge ${className}`}>
      {mode === 'live' && previewUrl && <img src={previewUrl} alt={t('edge.tag.live')} />}
      {mode === 'snapshot' && snapshotUrl && <img src={snapshotUrl} alt={t('edge.tag.snapshot')} />}

      {overlays}
      {!clipUrl && edge.clip?.status === 'pending' && !d.cancelled && (
        <span className="cctv-edge__pending">{t('edge.clipPending')}</span>
      )}
    </div>
  );
}
