/**
 * Replaying a stored evidence clip — the CCTV review an operator (or a booth audience) does
 * when they ask "show me the fall again".
 *
 *   play / pause, 0.25× · 0.5× · 1×, one frame back or forward (1/15 s: the edge clip is 15 fps)
 *   a scrubber with a marker at the fall — `fallAt` relative to the clip's own start
 *   "Loop the fall": 2 s before it to 4 s after, over and over
 *   zoom: wheel or pinch about the pointer, drag to pan, 2× button, double-click to reset
 *   expand: the same player in a large dialog
 *
 * The clip is served from a signed link that answers Range requests (server routes/ingest.js
 * /evidence), which is what lets the scrubber seek. `children` are overlays drawn over the
 * picture and NOT zoomed with it (the camera's tag and clock, EdgeFeed's counters).
 */

import { useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight, Maximize2, Pause, Play, Repeat, ZoomIn } from 'lucide-react';
import { t } from '../../lib/i18n';
import { Modal } from './index';
import './clipReplay.scss';

const SPEEDS = [0.25, 0.5, 1] as const;
const ZOOM_MAX = 6;
const LOOP_BEFORE_SEC = 2;
const LOOP_AFTER_SEC = 4;

type View = { s: number; x: number; y: number };
const NO_ZOOM: View = { s: 1, x: 0, y: 0 };

export interface ClipReplayProps {
  src: string;
  /** The clip's first and last frame, wall-clock (X-Clip-Start / X-Clip-End). */
  startAt?: string | null;
  endAt?: string | null;
  /** When the person reached the floor — the scrubber's marker. */
  fallAt?: string | null;
  fps?: number;
  label: string;
  className?: string;
  /** Show the expand button (off inside the expanded dialog itself). */
  expandable?: boolean;
  /** The dialog's player: larger controls, starts on the fall loop. */
  large?: boolean;
  children?: ReactNode;
}

const fmt = (sec: number) => {
  const s = Math.max(0, sec);
  return `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`;
};

export function ClipReplay({
  src, startAt, endAt, fallAt, fps = 15, label, className = '', expandable = true, large = false, children,
}: ClipReplayProps) {
  const video = useRef<HTMLVideoElement>(null);
  const viewRef = useRef<HTMLDivElement>(null);
  const [playing, setPlaying] = useState(true);
  const [rate, setRate] = useState<number>(1);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [loopFall, setLoopFall] = useState(large);
  const [view, setView] = useState<View>(NO_ZOOM);
  const [expanded, setExpanded] = useState(false);

  // Where the fall is in the clip. The start is the server's X-Clip-Start; without it, the end
  // minus the clip's length.
  const startMs = startAt ? Date.parse(startAt) : endAt && duration ? Date.parse(endAt) - duration * 1000 : NaN;
  const fallRaw = fallAt && Number.isFinite(startMs) ? (Date.parse(fallAt) - startMs) / 1000 : null;
  const fallSec = fallRaw != null && duration > 0 && fallRaw >= 0 && fallRaw <= duration + 0.5 ? Math.min(fallRaw, duration) : null;
  const loopFrom = fallSec != null ? Math.max(0, fallSec - LOOP_BEFORE_SEC) : 0;
  const loopTo = fallSec != null ? Math.min(duration, fallSec + LOOP_AFTER_SEC) : duration;
  const looping = loopFall && fallSec != null;

  // ── Playback ──
  useEffect(() => {
    const v = video.current;
    if (!v) return;
    v.playbackRate = rate;
  }, [rate]);

  useEffect(() => {
    const v = video.current;
    if (!v) return;
    if (playing) void v.play().catch(() => setPlaying(false));
    else v.pause();
  }, [playing, src]);

  // A smooth scrubber while playing, and the fall loop held to its window.
  useEffect(() => {
    if (!playing) return undefined;
    let raf = 0;
    const tick = () => {
      const v = video.current;
      if (v) {
        if (looping && (v.currentTime >= loopTo - 0.02 || v.currentTime < loopFrom - 0.25)) v.currentTime = loopFrom;
        setTime(v.currentTime);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, looping, loopFrom, loopTo]);

  const seek = useCallback((sec: number) => {
    const v = video.current;
    if (!v) return;
    const to = Math.max(0, Math.min(v.duration || duration, sec));
    v.currentTime = to;
    setTime(to);
  }, [duration]);

  const step = (frames: number) => {
    setPlaying(false);
    const v = video.current;
    if (v) seek(v.currentTime + frames / fps);
  };

  const toggleLoop = () => {
    const next = !loopFall;
    setLoopFall(next);
    if (next && fallSec != null) { seek(loopFrom); setPlaying(true); }
  };

  // ── Zoom and pan ──
  const clampView = useCallback((v: View): View => {
    const el = viewRef.current;
    const s = Math.max(1, Math.min(ZOOM_MAX, v.s));
    if (!el || s === 1) return { s, x: 0, y: 0 };
    const w = el.clientWidth;
    const h = el.clientHeight;
    return { s, x: Math.min(0, Math.max(w - w * s, v.x)), y: Math.min(0, Math.max(h - h * s, v.y)) };
  }, []);

  /** Zoom to `s` keeping the point (px, py) of the view where it is. */
  const zoomAbout = useCallback((s: number, px: number, py: number) => {
    setView((v) => {
      const k = Math.max(1, Math.min(ZOOM_MAX, s)) / v.s;
      return clampView({ s: v.s * k, x: px - (px - v.x) * k, y: py - (py - v.y) * k });
    });
  }, [clampView]);

  // Wheel: a native listener, because React's is passive and the page must not scroll. Inline
  // (in a scrolling panel) the wheel zooms once the picture has been clicked, or with a
  // trackpad pinch (ctrlKey) — so scrolling past the video still scrolls the panel.
  const armed = useRef(large);
  useEffect(() => {
    const el = viewRef.current;
    if (!el) return undefined;
    const onWheel = (e: WheelEvent) => {
      if (!armed.current && !e.ctrlKey) return;
      e.preventDefault();
      const r = el.getBoundingClientRect();
      setView((v) => {
        const s = Math.max(1, Math.min(ZOOM_MAX, v.s * Math.exp(-e.deltaY * 0.0015)));
        const k = s / v.s;
        const px = e.clientX - r.left;
        const py = e.clientY - r.top;
        return clampView({ s, x: px - (px - v.x) * k, y: py - (py - v.y) * k });
      });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [clampView]);

  // Drag to pan (one pointer), pinch to zoom (two).
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<{ d: number; s: number } | null>(null);
  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('button')) return;
    armed.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      pinch.current = { d: Math.hypot(a.x - b.x, a.y - b.y), s: view.s };
    }
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const prev = pointers.current.get(e.pointerId);
    if (!prev) return;
    const now = { x: e.clientX, y: e.clientY };
    pointers.current.set(e.pointerId, now);
    if (pointers.current.size === 2 && pinch.current) {
      const [a, b] = [...pointers.current.values()];
      const r = e.currentTarget.getBoundingClientRect();
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      zoomAbout(pinch.current.s * (d / Math.max(1, pinch.current.d)), (a.x + b.x) / 2 - r.left, (a.y + b.y) / 2 - r.top);
      return;
    }
    setView((v) => (v.s === 1 ? v : clampView({ ...v, x: v.x + now.x - prev.x, y: v.y + now.y - prev.y })));
  };
  const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size < 2) pinch.current = null;
  };

  const zoom2x = () => {
    const el = viewRef.current;
    if (!el) return;
    if (view.s >= 2) { setView(NO_ZOOM); return; }
    setView(clampView({ s: 2, x: -el.clientWidth / 2, y: -el.clientHeight / 2 }));
  };

  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === ' ') { e.preventDefault(); setPlaying((p) => !p); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); step(-1); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); step(1); }
  };

  const openLarge = () => { setPlaying(false); setExpanded(true); };

  const pct = (sec: number) => (duration > 0 ? `${(100 * sec) / duration}%` : '0%');

  return (
    <div className={`clip-replay${large ? ' clip-replay--large' : ''} ${className}`} tabIndex={0} onKeyDown={onKeyDown}
         aria-label={label}>
      <div
        ref={viewRef}
        className={`cctv-feed cctv-once cctv-edge clip-replay__view${view.s > 1 ? ' is-zoomed' : ''}`}
        onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}
        onDoubleClick={() => setView(NO_ZOOM)}
        onMouseLeave={() => { armed.current = large; }}
        title={t('replay.zoomHint')}
      >
        <div className="clip-replay__stage" style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.s})` }}>
          <video
            ref={video}
            src={src}
            muted playsInline loop={!looping} preload="auto" autoPlay
            aria-label={label}
            onLoadedMetadata={(e) => { setDuration(e.currentTarget.duration || 0); e.currentTarget.playbackRate = rate; }}
            onDurationChange={(e) => setDuration(e.currentTarget.duration || 0)}
            onTimeUpdate={(e) => { if (!playing) setTime(e.currentTarget.currentTime); }}
            onSeeked={(e) => setTime(e.currentTarget.currentTime)}
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
            // The fall loop reaching the clip's own end: back to 2 s before the fall.
            onEnded={() => { if (looping) { seek(loopFrom); void video.current?.play().catch(() => undefined); } }}
          />
        </div>
        {children}
        {view.s > 1 && <span className="clip-replay__zoom">{view.s.toFixed(1)}×</span>}
      </div>

      <div className="clip-replay__bar">
        <button type="button" className="clip-replay__btn" onClick={() => setPlaying((p) => !p)}
                aria-label={playing ? t('replay.pause') : t('replay.play')} title={playing ? t('replay.pause') : t('replay.play')}>
          {playing ? <Pause aria-hidden /> : <Play aria-hidden />}
        </button>
        <button type="button" className="clip-replay__btn" onClick={() => step(-1)} aria-label={t('replay.stepBack')} title={t('replay.stepBack')}>
          <ChevronLeft aria-hidden />
        </button>
        <button type="button" className="clip-replay__btn" onClick={() => step(1)} aria-label={t('replay.stepFwd')} title={t('replay.stepFwd')}>
          <ChevronRight aria-hidden />
        </button>

        <div className="clip-replay__scrub">
          <div className="clip-replay__track" aria-hidden>
            {looping && <span className="clip-replay__loop" style={{ left: pct(loopFrom), width: `calc(${pct(loopTo)} - ${pct(loopFrom)})` }} />}
            <span className="clip-replay__fill" style={{ width: pct(time) }} />
            {fallSec != null && (
              <span className="clip-replay__fall" style={{ left: pct(fallSec) }}>
                <b>{t('replay.fallMarker')}</b>
              </span>
            )}
          </div>
          <input
            type="range" min={0} max={duration || 0} step={1 / fps} value={Math.min(time, duration || 0)}
            aria-label={t('replay.scrub')}
            onChange={(e) => seek(Number(e.currentTarget.value))}
          />
        </div>
        <span className="clip-replay__time numeric">{fmt(time)}<small> / {fmt(duration)}</small></span>

        <div className="clip-replay__speeds" role="group" aria-label={t('replay.speed')}>
          {SPEEDS.map((s) => (
            <button key={s} type="button" aria-pressed={rate === s} onClick={() => setRate(s)}>{s === 1 ? '1×' : `${s}×`}</button>
          ))}
        </div>
        {fallSec != null && (
          <button type="button" className={`clip-replay__btn clip-replay__btn--text${looping ? ' is-on' : ''}`} aria-pressed={looping}
                  onClick={toggleLoop} title={t('replay.loopFallTitle')}>
            <Repeat aria-hidden /> <span>{t('replay.loopFall')}</span>
          </button>
        )}
        <button type="button" className={`clip-replay__btn${view.s >= 2 ? ' is-on' : ''}`} onClick={zoom2x}
                aria-label={view.s >= 2 ? t('replay.zoomReset') : t('replay.zoom2x')} title={view.s >= 2 ? t('replay.zoomReset') : t('replay.zoom2x')}>
          <ZoomIn aria-hidden />
        </button>
        {expandable && (
          <button type="button" className="clip-replay__btn" onClick={openLarge} aria-label={t('replay.expand')} title={t('replay.expand')}>
            <Maximize2 aria-hidden />
          </button>
        )}
      </div>

      {expandable && (
        <Modal open={expanded} onClose={() => setExpanded(false)} title={t('replay.title')} subtitle={t('replay.zoomHint')} width={1100}>
          <ClipReplay src={src} startAt={startAt} endAt={endAt} fallAt={fallAt} fps={fps} label={label} expandable={false} large>
            {children}
          </ClipReplay>
        </Modal>
      )}
    </div>
  );
}
