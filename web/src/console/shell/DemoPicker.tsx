/**
 * "Run demo" — pick which demonstration plays, from the header.
 *
 * Each item plays one story end to end, in the order the demonstration is told
 * (docs/16-DEMO-USE-CASES.md): the citizen's Apple Watch raising an SOS; a mall camera and a
 * home thermal sensor each seeing a person collapse; a park camera and a 999 caller reporting
 * the same person; two of those at once in two places; and, last, the road collision. Picking
 * one puts the trial in MANUAL mode — nothing else starts by itself afterwards, so a recording
 * is never interrupted by the next scenario in the sequence. "Automatic sequence" hands it back.
 *
 * If a demo is still running, the room is asked once and the PoC is restarted first.
 */

import { useEffect, useRef, useState } from 'react';
import {
  Building2, Car, ChevronDown, House, Layers, Loader2, PlayCircle, Repeat, Store, Watch, type LucideIcon,
} from 'lucide-react';
import { api, ApiError } from '../../lib/api';
import { navigate } from '../../lib/router';
import { resyncNow } from '../../lib/socket';
import { resetDetail } from '../../lib/stores/detail';
import { resetDirector } from '../../lib/stores/director';
import { useSim } from '../../lib/stores/live';
import { toast } from '../../lib/stores/toast';
import { t } from '../../lib/i18n';
import './demoPicker.scss';

interface DemoItem {
  key: string;
  icon: LucideIcon;
  /** i18n keys — resolved with t() at render time. */
  title: string;
  body: string;
  run: () => Promise<string | null>;
  /** Where the room should be looking once it starts. */
  go: string;
}

const scenario = (id: string) => async () => { await api.sim.next(id, true); return null; };

const MAIN: DemoItem[] = [
  {
    key: 'watch', icon: Watch, title: 'demo.menu.watch.title',
    body: 'demo.menu.watch.body',
    run: async () => { const r = await api.sim.watchSos(); return t('demo.watchSosNote', { ref: r.ref, citizen: r.citizen, bpm: r.bpm }); },
    go: '/live',
  },
  {
    key: 'mall', icon: Store, title: 'demo.menu.mall.title',
    body: 'demo.menu.mall.body',
    run: scenario('DEMO-6'), go: '/live',
  },
  {
    key: 'home', icon: House, title: 'demo.menu.home.title',
    body: 'demo.menu.home.body',
    run: scenario('DEMO-7'), go: '/live',
  },
  {
    key: 'park', icon: Building2, title: 'demo.menu.park.title',
    body: 'demo.menu.park.body',
    run: scenario('DEMO-8'), go: '/live',
  },
  {
    key: 'both', icon: Layers, title: 'demo.menu.both.title',
    body: 'demo.menu.both.body',
    run: scenario('DEMO-9'), go: '/live',
  },
  {
    key: 'cctv', icon: Car, title: 'demo.menu.cctv.title',
    body: 'demo.menu.cctv.body',
    run: scenario('DEMO-1'), go: '/live',
  },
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
          if (!window.confirm(t('demo.confirmRunning'))) return;
          await clear();
          note = await item.run();
        }
        toast({ level: 'success', title: t('demo.startedTitle', { title: t(item.title) }), body: note ?? t('demo.startedBody') });
      }
      setOpen(false);
      navigate(item.go);
    } catch (e) {
      toast({ level: 'danger', title: t('demo.startFailed'), body: (e as Error).message });
    } finally {
      setBusy(null);
    }
  };

  const setAuto = async (auto: boolean) => {
    try {
      await api.sim.demoMode(!auto);
      toast({ level: 'info', title: auto ? t('demo.autoOn') : t('demo.manualOn') });
    } catch (e) {
      toast({ level: 'danger', title: t('demo.modeFailed'), body: (e as Error).message });
    }
  };

  const row = (item: DemoItem, n?: number) => (
    <li key={item.key}>
      <button type="button" className="demo-pick__item" disabled={busy != null} onClick={() => void play(item)}>
        <span className="demo-pick__icon">{busy === item.key ? <Loader2 className="spin" aria-hidden /> : <item.icon aria-hidden />}</span>
        <span className="demo-pick__text">
          <strong>{n != null && <b>{n}</b>}{t(item.title)}</strong>
          <span>{t(item.body)}</span>
        </span>
      </button>
    </li>
  );

  return (
    <div className="demo-pick" ref={ref}>
      <button type="button" className="demo-pick__trigger" aria-expanded={open} aria-haspopup="menu" onClick={() => setOpen((o) => !o)}>
        <PlayCircle aria-hidden /> <span>{t('demo.runDemo')}</span> <ChevronDown aria-hidden />
      </button>
      {open && (
        <div className="demo-pick__panel" role="menu">
          <header>
            <strong>{t('demo.panelTitle')}</strong>
            <span>{t('demo.panelHint')}</span>
          </header>
          <ol className="demo-pick__list">{MAIN.map((d, i) => row(d, i + 1))}</ol>
          <footer>
            <Repeat aria-hidden />
            <span>{manual ? t('demo.modeManualLine') : t('demo.modeAutoLine')}</span>
            <button type="button" onClick={() => void setAuto(manual)}>{manual ? t('demo.switchAuto') : t('demo.switchManual')}</button>
          </footer>
        </div>
      )}
    </div>
  );
}
