/**
 * The mobile surface. ONE endpoint: /app.
 *
 * After login the authenticated user's ROLE selects the surface — responder, citizen,
 * hospital, or Civil Defence / Police. No URL reveals which; a responder cannot navigate to a citizen screen and
 * vice versa, because neither route exists. See docs/07-MOBILE-APP-SPEC.md §1.
 */

import { useEffect, useState, useCallback } from 'react';
import { Loader2, AlertTriangle, Phone, Ambulance } from 'lucide-react';

import { useSession, loadBootstrap, signIn, signOut } from '../lib/stores/session';
import { t } from '../lib/i18n';
import { DEMO_ADMIN, DEMO_PASSWORD, demoAccountsFor, type DemoGroup } from '../lib/demoAccounts';
import { api } from '../lib/api';
import { toast } from '../lib/stores/toast';
import { Button, Field, ErrorState, Toaster } from '../shared/ui';
import { ResponderSurface } from './responder/ResponderSurface';
import { CitizenSurface } from './citizen/CitizenSurface';
import { HospitalSurface } from './partner/HospitalSurface';
import { AgencySurface } from './partner/AgencySurface';
import { UaePassOr, UaePassSignIn } from '../shared/uaepass/UaePassSignIn';
import { LanguageSetting, MobileLogoBand, MobilePoweredBy, ThemeToggle } from './common/MobileChrome';
import { ReportStudioHost } from '../shared/report/ReportStudio';
import './mobile.scss';
import './mobile-live.scss';

export function MobileApp() {
  const { status, user, error, dbDown } = useSession();

  useEffect(() => { void loadBootstrap(); }, []);

  if (status === 'idle' || status === 'loading') {
    return (
      <div className="m-boot">
        <img className="m-boot__logo" src="/brand/dubai-ambulance-logo.png" alt={t('mobile.logoDcasAlt')} />
        <Loader2 className="u-spin" aria-hidden />
      </div>
    );
  }

  if (status === 'error') {
    return (
      <div className="m-boot">
        <ErrorState
          title={dbDown ? t('app.dbDown') : t('common.offline')}
          body={error ?? undefined}
          onRetry={() => void loadBootstrap()}
        />
        {/* The app must NEVER be the only way to get help. */}
        <EmergencyNumbers />
      </div>
    );
  }

  if (!user) return <><MobileLogin /><MobilePoweredBy /></>;

  return (
    <>
      {user.role === 'responder' ? <ResponderSurface />
        : user.role === 'citizen' ? <CitizenSurface />
          : user.role === 'hospital_ed' ? <HospitalSurface />
            : user.role === 'civil_defence' || user.role === 'police_field' ? <AgencySurface />
              : <ConsoleAccount />}
      <ReportStudioHost />
      <Toaster />
      <MobilePoweredBy raised />
    </>
  );
}

// ── Login ────────────────────────────────────────────────────────────────────

function MobileLogin() {
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  /** A crew account's demo area: where to bring its ambulance once signed in ('keep' = stay). */
  const [area, setArea] = useState('keep');

  const submit = useCallback(async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setErr(null);
    try {
      await signIn(identifier, password);
      if (area !== 'keep' && /^RSP-/i.test(identifier)) {
        api.demo.moveMyUnit(area)
          .then((r) => toast({ level: 'info', title: t('demo.moved.title'), body: t(r.moved ? 'demo.moved.body' : 'demo.moved.busy', { station: r.station.name }) }))
          .catch(() => toast({ level: 'warning', title: t('demo.moved.failed') }));
      }
    } catch {
      setErr(t('auth.failed'));
    } finally {
      setBusy(false);
    }
  }, [identifier, password, area]);

  return (
    <div className="m-login">
      <MobileLogoBand />

      <div className="m-login__body">
        <form className="m-login__form" onSubmit={submit}>
          <div className="m-login__head">
            <span className="m-login__product"><Ambulance aria-hidden /> {t('app.name')}</span>
            <span className="m-login__tagline">{t('app.tagline')}</span>
          </div>
          <h1 className="m-login__title">{t('auth.signIn')}</h1>

          {/* UAE PASS first: the UAE Design System makes it the primary way in. */}
          <UaePassSignIn surface="mobile" />
          <UaePassOr label={t('uaepass.or')} />

          <Field label={t('auth.identifier')} error={err ?? undefined}>
            <input value={identifier} onChange={(e) => setIdentifier(e.target.value)}
                   autoComplete="username" autoCapitalize="characters" required
                   inputMode="text" />
          </Field>
          <Field label={t('auth.password')}>
            <input type="password" value={password} onChange={(e) => setPassword(e.target.value)}
                   autoComplete="current-password" required />
          </Field>

          <Button type="submit" variant="primary" size="lg" className="m-login__submit" block loading={busy}>
            {t('auth.signIn')}
          </Button>

          <DemoCredentials onPick={(a) => { setIdentifier(a.identifier); setPassword(a.password); }} area={area} onArea={setArea} />
        </form>

        {/* Always present, on every screen of the citizen path — including before login. */}
        <EmergencyNumbers />

        {/* Before sign-in the language is chosen here; after it, on the More tab. */}
        <div className="m-login__lang"><LanguageSetting /></div>

        <footer className="m-login__foot">
          <span>{t('auth.copyright', { year: new Date().getFullYear() })}</span>
          <ThemeToggle />
        </footer>
      </div>
    </div>
  );
}

/**
 * The seeded accounts, by type: pick a type, then the account — the form fills itself. A phone
 * is the worst place to type `RSP-AMB122` from a slide. Ambulances are listed from the server
 * with where each is based, and a crew account can be brought to the area the next use case
 * plays in (server sim/live.js relocateUnit), so the phone in the presenter's hand is the
 * crew the AI sends. The console credential is a line of text, not an option: a console
 * account on a phone reaches a dead end (ConsoleAccount below).
 */
const DEMO_GROUPS: DemoGroup[] = ['citizen', 'ambulance', 'hospital', 'civil_defence', 'police'];
const DEMO_AREAS = ['keep', 'dso', 'gitex', 'intl', 'mirdif'] as const;

interface DemoOption { identifier: string; password: string; title: string; detail: string }

function DemoCredentials({ onPick, area, onArea }: {
  onPick: (a: { identifier: string; password: string }) => void;
  area: string;
  onArea: (area: string) => void;
}) {
  const [group, setGroup] = useState<DemoGroup>('citizen');
  const [picked, setPicked] = useState('');
  const [crews, setCrews] = useState<Array<{ account: string; callsign: string; kind: string; station: string | null; area: string | null }> | null>(null);

  useEffect(() => {
    let cancelled = false;
    api.demo.crews().then((r) => { if (!cancelled) setCrews(r.crews); }).catch(() => { /* the static list stands in */ });
    return () => { cancelled = true; };
  }, []);

  const options: DemoOption[] = group === 'ambulance' && crews?.length
    ? crews.map((c) => ({
      identifier: c.account, password: DEMO_PASSWORD,
      title: `${c.callsign} · ${c.kind}${c.area ? ` — ${t(`demo.zone.${c.area}`)}` : ''}`,
      detail: t('demo.basedAt', { station: c.station ?? '—' }),
    }))
    : demoAccountsFor('mobile').filter((a) => a.group === group).map((a) => ({
      identifier: a.identifier, password: a.password,
      title: `${a.role}${a.note ? ` · ${a.note}` : ''}`,
      detail: '',
    }));
  const current = options.find((o) => o.identifier === picked) ?? null;

  const choose = (id: string) => {
    setPicked(id);
    const o = options.find((x) => x.identifier === id);
    if (o) onPick(o);
  };

  return (
    <div className="m-demo">
      <span className="m-demo__title">{t('auth.demoAccounts')}</span>
      <label className="m-demo__field">
        <span>{t('demo.type')}</span>
        <select value={group} onChange={(e) => { setGroup(e.target.value as DemoGroup); setPicked(''); onArea('keep'); }}>
          {DEMO_GROUPS.map((g) => <option key={g} value={g}>{t(`demo.type.${g}`)}</option>)}
        </select>
      </label>
      <label className="m-demo__field">
        <span>{t('demo.account')}</span>
        <select value={picked} onChange={(e) => choose(e.target.value)}>
          <option value="" disabled>{t('demo.choose')}</option>
          {options.map((o) => <option key={o.identifier} value={o.identifier}>{o.title}</option>)}
        </select>
      </label>
      {current && (
        <div className="m-demo__picked">
          <b>{current.title}</b>
          <small>{current.detail ? `${current.detail} · ` : ''}{current.identifier} · {current.password}</small>
        </div>
      )}
      {group === 'ambulance' && (
        <label className="m-demo__field">
          <span>{t('demo.area')}</span>
          <select value={area} onChange={(e) => onArea(e.target.value)}>
            {DEMO_AREAS.map((a) => <option key={a} value={a}>{t(`demo.area.${a === 'keep' ? 'keep' : a}`)}</option>)}
          </select>
          <small className="m-demo__hint">{t('demo.areaHint')}</small>
        </label>
      )}
      <span className="m-demo__foot">
        {t('auth.demoConsoleHint', { id: DEMO_ADMIN.identifier, pw: DEMO_ADMIN.password })}
      </span>
    </div>
  );
}

// ── Emergency numbers — never hidden behind the app ──────────────────────────

/**
 * `on998`: signed in to the ERSS app, 998 rings the AI call-taker in the app (citizen
 * AiCall) instead of the public network — the demonstration line, never the real 998.
 */
export function EmergencyNumbers({ on998 }: { on998?: () => void } = {}) {
  const numbers = [
    { no: '998', label: t('agency.DCAS') },
    { no: '999', label: t('agency.POLICE') },
    { no: '997', label: t('agency.CIVIL_DEFENCE') },
    { no: '996', label: t('agency.COASTGUARD') },
  ];
  return (
    <div className="m-numbers" role="group" aria-label={t('mobile.emergencyNumbers')}>
      {numbers.map((n) => (n.no === '998' && on998 ? (
        <button key={n.no} type="button" className="m-numbers__btn is-ai" onClick={on998}>
          <Phone aria-hidden />
          <span className="m-numbers__no">{n.no}</span>
          <span className="m-numbers__label">{t('aicall.tileLabel')}</span>
        </button>
      ) : (
        <a key={n.no} className="m-numbers__btn" href={`tel:${n.no}`}>
          <Phone aria-hidden />
          <span className="m-numbers__no">{n.no}</span>
          <span className="m-numbers__label">{n.label}</span>
        </a>
      )))}
    </div>
  );
}

function ConsoleAccount() {
  return (
    <div className="m-boot">
      <AlertTriangle aria-hidden />
      <div className="m-boot__title">{t('mobile.consoleAccount')}</div>
      <p className="m-boot__msg">{t('auth.consoleOnly')}</p>
      <Button variant="secondary" size="lg" onClick={() => void signOut()}>
        {t('auth.signOut')}
      </Button>
    </div>
  );
}
