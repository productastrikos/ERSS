/**
 * One CCTV feed, played inline.
 *
 * The reason this is a component rather than a bare `<video>`: a camera feed that is not
 * there must SAY it is not there. A missing clip renders as a black rectangle, which on a
 * video wall is indistinguishable from a working camera pointed at a dark room — the
 * worst possible failure for a surface whose whole job is telling an operator what is
 * happening. An unreachable feed shows the camera's id and the word "no signal", which is
 * what a real control room shows and what a demonstration needs when the media for a
 * scenario has not been dropped in yet.
 *
 * `once` is for a person down. A loop would show them getting up again; instead the clip
 * (the camera's pre-alarm buffer: walking, hand to chest, down) plays once, in step with the
 * detection that started it, and then the last frame stays up as the live picture — sensor
 * grain moving over it, the clock running — because a person who is not moving IS a still
 * image on a live feed.
 */

import { useEffect, useRef, useState } from 'react';
import { VideoOff } from 'lucide-react';
import { t, dateLocale } from '../../lib/i18n';
import { useNow } from '../../lib/stores/now';
import type { CctvOnce } from './cctvOnce';

export function CctvFeed({ src, label, className = '', once }: {
  src: string | null | undefined;
  /** The camera's id or name — shown as the fallback's caption, and as the a11y label. */
  label: string;
  className?: string;
  once?: CctvOnce | null;
}) {
  const [failed, setFailed] = useState(false);

  if (!src || failed) {
    return (
      <div className={`cctv-feed cctv-feed--down ${className}`} role="img" aria-label={`${label} — ${t('cctv.noSignal')}`}>
        <VideoOff aria-hidden />
        <span>{t('cctv.noSignal')}</span>
        <small>{label}</small>
      </div>
    );
  }

  if (once) return <OnceFeed src={src} label={label} className={className} once={once} onFail={() => setFailed(true)} />;

  return (
    <video
      className={`cctv-feed ${className}`}
      src={src}
      autoPlay muted loop playsInline
      aria-label={label}
      onError={() => setFailed(true)}
    />
  );
}

const gst = (ms: number) => new Date(ms).toLocaleTimeString(dateLocale(), { hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'Asia/Dubai' });

function OnceFeed({ src, label, className, once, onFail }: {
  src: string; label: string; className: string; once: CctvOnce; onFail: () => void;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const [held, setHeld] = useState(false);
  /** Where the clip is, in seconds: the pre-alarm tag follows the picture, not a clock. */
  const [pos, setPos] = useState(0);
  const now = useNow();

  // In step with the detection while its clip is still running: a second panel opened a few
  // seconds later joins where the first one is. Opened after the clip's window — the operator
  // clicked in later, or this computer's clock and the server's disagree — the clip plays
  // once from the start and then holds, so the fall is always seen, never only its last frame.
  useEffect(() => {
    const v = video.current;
    if (!v) return undefined;
    setHeld(false);
    const sync = () => {
      const at = (Date.now() - Date.parse(once.startedAt)) / 1000;
      const inWindow = Number.isFinite(at) && at > 0.5 && Number.isFinite(v.duration) && at < v.duration - 1;
      v.currentTime = inWindow ? at : 0;
      void v.play().catch(() => { /* autoplay refused: the first frame still shows */ });
    };
    if (v.readyState >= 1) sync();
    else v.addEventListener('loadedmetadata', sync, { once: true });
    return () => v.removeEventListener('loadedmetadata', sync);
  }, [src, once.startedAt]);

  const preAlarm = !held && pos < once.bufferSec;

  return (
    <div className={`cctv-feed cctv-once${held ? ' is-held' : ''}${once.thermal ? ' is-thermal' : ''} ${className}`}>
      <video
        ref={video}
        src={src}
        muted playsInline preload="auto"
        aria-label={label}
        onTimeUpdate={(e) => setPos(e.currentTarget.currentTime)}
        onEnded={() => setHeld(true)}
        onError={onFail}
      />
      <span className="cctv-once__grain" aria-hidden />
      <span className={`cctv-once__tag${preAlarm ? ' is-buffer' : ''}`}>
        {preAlarm ? t('cctv.preAlarm') : <><i aria-hidden /> {t('cctv.live')}</>}
        {once.thermal && <b>{t('cctv.thermal')}</b>}
      </span>
      <span className="cctv-once__clock">{gst(now)}</span>
    </div>
  );
}
