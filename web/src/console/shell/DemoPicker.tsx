/**
 * "Run demo" — pick which demonstration plays, from the header.
 *
 * Each item plays one story end to end: the Apple Watch heart-rate spike that raises an SOS,
 * a road camera detecting a collision (with the witness call and the AI advisory), the AI
 * call-taker answering a 999 call, or the Events planner. Picking one puts the trial in
 * MANUAL mode — nothing else starts by itself afterwards, so a recording is never
 * interrupted by the next scenario in the sequence. "Automatic sequence" hands it back.
 *
 * If a demo is still running, the room is asked once and the PoC is restarted first.
 */

import { useEffect, useRef, useState } from 'react';
import {
  CalendarRange, Car, ChevronDown, Flame, HeartPulse, Loader2, Phone, PlayCircle, Repeat, Siren, Watch, type LucideIcon,
} from 'lucide-react';
import { api, ApiError } from '../../lib/api';
import { navigate } from '../../lib/router';
import { resyncNow } from '../../lib/socket';
import { resetDetail } from '../../lib/stores/detail';
import { resetDirector } from '../../lib/stores/director';
import { useSim } from '../../lib/stores/live';
import { toast } from '../../lib/stores/toast';
import './demoPicker.scss';

interface DemoItem {
  key: string;
  icon: LucideIcon;
  title: string;
  body: string;
  run: () => Promise<string | null>;
  /** Where the room should be looking once it starts. */
  go: string;
}

const scenario = (id: string) => async () => { await api.sim.next(id, true); return null; };

const MAIN: DemoItem[] = [
  {
    key: 'watch', icon: Watch, title: 'Apple Watch · heart-rate spike → SOS',
    body: 'A citizen\'s watch sees 168 bpm; the app raises an SOS with the vitals; the AI dispatches.',
    run: async () => { const r = await api.sim.watchSos(); return `SOS ${r.ref} from ${r.citizen}'s watch · ${r.bpm} bpm`; },
    go: '/live',
  },
  {
    key: 'cctv', icon: Car, title: 'CCTV · collision detected in seconds',
    body: 'A road camera sees a crash; the AI raises a P1 and dispatches. A witness calls (same incident, second report) and the AI advisory forecasts what comes next.',
    run: scenario('DEMO-1'), go: '/live',
  },
  {
    key: 'call', icon: Phone, title: '999 call · AI call-taker decides & dispatches',
    body: 'The AI answers a bystander, asks the questions, decides P1 cardiac arrest, opens the incident and sends an ALS crew.',
    run: scenario('DEMO-5'), go: '/live',
  },
  {
    key: 'events', icon: CalendarRange, title: 'Events · plan New Year\'s Eve at Burj Khalifa',
    body: 'Crowd forecast, exit choke points and where to stand the ambulances, phase by phase.',
    run: async () => null, go: '/events',
  },
];

const MORE: DemoItem[] = [
  { key: 'ped', icon: Siren, title: 'Pedestrian struck · International City', body: 'P2 camera detection.', run: scenario('DEMO-2'), go: '/live' },
  { key: 'collapse', icon: HeartPulse, title: 'Driver collapsed at the wheel · Mirdif', body: 'P1 cardiac, camera detection.', run: scenario('DEMO-3'), go: '/live' },
  { key: 'major', icon: Flame, title: 'Major incident · 3 at once · DSO', body: 'Collision, vehicle fire and queue shunt together.', run: scenario('DEMO-4'), go: '/live' },
];

export function DemoPicker({ onSelfReset }: { onSelfReset: () => void }) {
  const sim = useSim();
  const manual = Boolean(sim.state?.scenario?.manual);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return undefined;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', close); };
  }, [open]);

  const clear = async () => {
    onSelfReset();
    await api.sim.reset();
    resyncNow(); resetDetail(); resetDirector();
  };

  const play = async (item: DemoItem) => {
    setBusy(item.key);
    try {
      if (item.key !== 'events') {
        let note: string | null;
        try {
          note = await item.run();
        } catch (e) {
          if (!(e instanceof ApiError) || e.status !== 409) throw e;
          if (!window.confirm('A demo is still running. Clear it (Restart PoC) and start this one?')) return;
          await clear();
          note = await item.run();
        }
        toast({ level: 'success', title: `Demo started · ${item.title}`, body: note ?? 'Watch the live map — it starts in a few seconds.' });
      }
      setOpen(false);
      navigate(item.go);
    } catch (e) {
      toast({ level: 'danger', title: 'Could not start the demo', body: (e as Error).message });
    } finally {
      setBusy(null);
    }
  };

  const setAuto = async (auto: boolean) => {
    try {
      await api.sim.demoMode(!auto);
      toast({ level: 'info', title: auto ? 'Automatic sequence on — scenarios play one after another' : 'Manual — only the demo you pick plays' });
    } catch (e) {
      toast({ level: 'danger', title: 'Could not change the mode', body: (e as Error).message });
    }
  };

  const row = (item: DemoItem, n?: number) => (
    <li key={item.key}>
      <button type="button" className="demo-pick__item" disabled={busy != null} onClick={() => void play(item)}>
        <span className="demo-pick__icon">{busy === item.key ? <Loader2 className="spin" aria-hidden /> : <item.icon aria-hidden />}</span>
        <span className="demo-pick__text">
          <strong>{n != null && <b>{n}</b>}{item.title}</strong>
          <span>{item.body}</span>
        </span>
      </button>
    </li>
  );

  return (
    <div className="demo-pick" ref={ref}>
      <button type="button" className="demo-pick__trigger" aria-expanded={open} aria-haspopup="menu" onClick={() => setOpen((o) => !o)}>
        <PlayCircle aria-hidden /> <span>Run demo</span> <ChevronDown aria-hidden />
      </button>
      {open && (
        <div className="demo-pick__panel" role="menu">
          <header>
            <strong>Which demo do you want to see?</strong>
            <span>Each plays once, end to end. Anything still running is cleared first.</span>
          </header>
          <ol className="demo-pick__list">{MAIN.map((d, i) => row(d, i + 1))}</ol>
          <p className="demo-pick__eyebrow">More camera scenarios</p>
          <ul className="demo-pick__list demo-pick__list--more">{MORE.map((d) => row(d))}</ul>
          <footer>
            <Repeat aria-hidden />
            <span>{manual ? 'Manual: only what you pick plays' : 'Automatic: scenarios play one after another'}</span>
            <button type="button" onClick={() => void setAuto(manual)}>{manual ? 'Switch to automatic' : 'Switch to manual'}</button>
          </footer>
        </div>
      )}
    </div>
  );
}
