/**
 * Sign in with UAE PASS — the national digital identity, on both sign-in screens. docs/15.
 *
 * Follows the UAE PASS button guidelines and the UAE Design System's login block:
 *   · the wording is theirs ("Sign in with UAE PASS", and the line under it)
 *   · the button is one of the three permitted appearances, and its logo is the official mark
 *     with its green and red accents intact: black on a light page, white on a dark one
 *   · it sits ABOVE any other way in. The design system makes UAE PASS the primary option,
 *     with anything else offered below it
 *   · there is no "register here": a person without an account is sent to UAE PASS's own sign-up
 *
 * With credentials configured the button starts the real flow (server routes/uaepass.js). In
 * the trial's demo mode it opens a dialog that says plainly it is a simulation, asks for
 * nothing, and contacts nobody: it signs in one of the seeded people.
 */

import { useEffect, useRef, useState } from 'react';
import { Check, Loader2, ShieldCheck, X } from 'lucide-react';
import { api } from '../../lib/api';
import { t } from '../../lib/i18n';
import { useTheme } from '../../lib/stores/theme';
import { signInUaePassDemo, useSession } from '../../lib/stores/session';
import type { UaePassConfig, UaePassIdentity } from '../../lib/types';
import { SimulatedChip } from '../ui';
import './uaepass.scss';

export function UaePassSignIn({ surface }: { surface: 'console' | 'mobile' }) {
  const [config, setConfig] = useState<UaePassConfig | null>(null);
  const [open, setOpen] = useState(false);
  const { uaepassError } = useSession();
  const theme = useTheme();

  useEffect(() => {
    let live = true;
    api.auth.uaepass.config().then((c) => { if (live) setConfig(c); }).catch(() => { /* no button; the form still works */ });
    return () => { live = false; };
  }, []);

  if (!config?.available) return null;

  const start = () => {
    if (config.live) window.location.assign(api.auth.uaepass.startUrl(surface));
    else setOpen(true);
  };

  return (
    <div className="uaepass">
      <button type="button" className="uaepass__btn" onClick={start}>
        <img src={theme === 'dark' ? '/brand/uaepass-logo-black.svg' : '/brand/uaepass-logo-white.svg'} alt="" width={26} height={25} />
        {t('uaepass.signIn')}
      </button>
      <p className="uaepass__sub">{t('uaepass.sub')}</p>
      {uaepassError && <p className="uaepass__error" role="alert">{t(`uaepass.error.${uaepassError}`)}</p>}
      <p className="uaepass__signup">
        {t('uaepass.needAccount')}{' '}
        <a href={config.signupUrl} target="_blank" rel="noreferrer">{t('uaepass.createAccount')}</a>
      </p>
      {config.mode === 'staging' && config.sandbox && <p className="uaepass__note">{t('uaepass.sandboxNote')}</p>}

      {open && (
        <DemoDialog identities={config.identities.filter((i) => i.surface === surface)} onClose={() => setOpen(false)} />
      )}
    </div>
  );
}

/** The divider between UAE PASS and the other way in. */
export function UaePassOr({ label }: { label: string }) {
  return <div className="uaepass-or" role="separator"><span>{label}</span></div>;
}

/** What the signed-in person's session says, for the nav and the apps' More tab. */
export function UaePassVerified({ method }: { method: string | undefined }) {
  if (!method?.startsWith('uaepass')) return null;
  return (
    <span className="uaepass-verified">
      <ShieldCheck aria-hidden /> {t(method === 'uaepass' ? 'uaepass.verified' : 'uaepass.verifiedDemo')}
    </span>
  );
}

// ── The trial's dialog ───────────────────────────────────────────────────────

const STEPS = ['uaepass.demo.step.request', 'uaepass.demo.step.approve', 'uaepass.demo.step.match'] as const;
const STEP_MS = 850;

function DemoDialog({ identities, onClose }: { identities: UaePassIdentity[]; onClose: () => void }) {
  const [chosen, setChosen] = useState<UaePassIdentity | null>(null);
  const [step, setStep] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const timers = useRef<number[]>([]);

  useEffect(() => () => { for (const id of timers.current) window.clearTimeout(id); }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const pick = (who: UaePassIdentity) => {
    setChosen(who);
    setStep(0);
    setError(null);
    STEPS.forEach((_, i) => {
      timers.current.push(window.setTimeout(() => setStep(i + 1), STEP_MS * (i + 1)));
    });
    timers.current.push(window.setTimeout(() => {
      signInUaePassDemo(who.ref).catch(() => { setError(t('uaepass.demo.failed')); setChosen(null); });
    }, STEP_MS * (STEPS.length + 0.6)));
  };

  return (
    <div className="uaepass-sim" role="dialog" aria-modal="true" aria-label={t('uaepass.demo.title')}>
      <div className="uaepass-sim__card">
        <header className="uaepass-sim__head">
          <h2>{t('uaepass.demo.title')}</h2>
          <SimulatedChip label={t('uaepass.demo.chip')} />
          <button type="button" className="uaepass-sim__close" onClick={onClose} aria-label={t('common.close')}>
            <X aria-hidden />
          </button>
        </header>
        <p className="uaepass-sim__notice">{t('uaepass.demo.notice')}</p>

        {!chosen && (
          <ul className="uaepass-sim__list">
            {identities.map((who) => (
              <li key={who.ref}>
                <button type="button" onClick={() => pick(who)}>
                  <b>{who.name}</b>
                  <small>{who.role}{who.detail && who.detail !== who.name ? ` · ${who.detail}` : ''}</small>
                  <span className="uaepass-sim__id">{who.maskedId}</span>
                </button>
              </li>
            ))}
          </ul>
        )}

        {chosen && (
          <div className="uaepass-sim__progress" aria-live="polite">
            <strong>{chosen.name}</strong>
            <ol>
              {STEPS.map((key, i) => {
                const state = step > i ? 'done' : step === i ? 'active' : 'todo';
                return (
                  <li key={key} className={`is-${state}`}>
                    {state === 'done' ? <Check aria-hidden /> : state === 'active' ? <Loader2 className="u-spin" aria-hidden /> : <span className="uaepass-sim__dot" aria-hidden />}
                    {t(key)}
                  </li>
                );
              })}
            </ol>
          </div>
        )}
        {error && <p className="uaepass__error" role="alert">{error}</p>}
      </div>
    </div>
  );
}
