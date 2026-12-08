/**
 * Chrome both mobile surfaces share: the light/dark switch, the connection light, and the
 * Appearance and Language settings on the More tab.
 *
 * The app keeps its own theme, separate from the console's (lib/stores/theme.ts), and by
 * default follows the phone's light/dark setting. The connection light is there because both apps are LIVE
 * now — the crew's offer and the caller's ambulance arrive over the socket — and a phone that
 * has silently dropped off the platform must say so, not just look quiet.
 */

import { Moon, Sun } from 'lucide-react';
import { setThemePref, toggleTheme, useTheme, useThemePref, type ThemePref } from '../../lib/stores/theme';
import { useSocketStatus } from '../../lib/socket';
import { availableLocales, LOCALE_LABELS, switchLocaleAndReload, t, useLocale, type Locale } from '../../lib/i18n';
import { Segmented } from '../../shared/ui';

/** The strip at the very top of every app screen: the Government of Dubai logo at the start,
 *  Dubai Ambulance at the end, on white in both themes so each keeps its approved
 *  colours — the console header's logo row (console/ConsoleApp.tsx, shell-header__tile). */
export function MobileLogoBand() {
  return (
    <div className="m-logoband">
      <img className="m-logoband__gov" src="/brand/gov-dubai-logo.svg" alt={t('mobile.logoGovAlt')} />
      <img className="m-logoband__dcas" src="/brand/dubai-ambulance-logo.png" alt={t('mobile.logoDcasAlt')} />
    </div>
  );
}

/** A faint "Powered by Astrikos" mark pinned to the bottom-right corner of the screen,
 *  whatever is on it. `raised` lifts it clear of the tab bar once someone is signed in. */
export function MobilePoweredBy({ raised = false }: { raised?: boolean }) {
  return (
    <div className={`m-poweredby${raised ? ' m-poweredby--raised' : ''}`} aria-hidden>
      <span>{t('console.poweredBy')}</span>
      <img src="/brand/astrikos-logo.png" alt="" />
    </div>
  );
}

export function ThemeToggle() {
  const dark = useTheme() === 'dark';
  const label = t(dark ? 'mobile.themeToLight' : 'mobile.themeToDark');
  return (
    <button type="button" className="m-iconbtn" onClick={toggleTheme} aria-label={label} title={label}>
      {dark ? <Sun aria-hidden /> : <Moon aria-hidden />}
    </button>
  );
}

const LIVE_TEXT = { live: 'mobile.live.live', connecting: 'mobile.live.connecting', reconnecting: 'mobile.live.reconnecting', offline: 'mobile.live.offline', idle: 'mobile.live.offline' } as const;

/** Whether this phone is connected to the platform right now. */
export function LiveBadge() {
  const { status } = useSocketStatus();
  const tone = status === 'live' ? 'live' : status === 'offline' || status === 'idle' ? 'off' : 'wait';
  return (
    <span className={`m-live m-live--${tone}`} role="status" aria-live="polite" title={tone === 'live' ? t('mobile.live.connectedTip') : undefined}>
      <span className="m-live__dot" aria-hidden />
      {t(LIVE_TEXT[status])}
    </span>
  );
}

/**
 * The app's language — on the More tab (and the sign-in screen), never floating over the top of
 * the screen: pinned to the corner, the picker sat on the Government of Dubai logo in the logo
 * band. Picking one reloads with ?lang=, as the console's picker does (lib/i18n.ts).
 */
export function LanguageSetting() {
  const current = useLocale();
  return (
    <div className="m-setting">
      <span className="m-setting__label">{t('lang.label')}</span>
      <Segmented<Locale> value={current} ariaLabel={t('lang.label')}
        onChange={(l) => { if (l !== current) switchLocaleAndReload(l); }}
        options={availableLocales.map((l) => ({ value: l, label: LOCALE_LABELS[l] }))} />
    </div>
  );
}

/** Follow the phone, or pin light or dark — stated as a choice rather than hidden behind
 *  an icon. "Phone" is the default: the app matches the rest of the device. */
export function AppearanceSetting() {
  const pref = useThemePref();
  return (
    <div className="m-setting">
      <span className="m-setting__label">{t('mobile.appearance')}</span>
      <Segmented<ThemePref> value={pref} ariaLabel={t('mobile.appearance')} onChange={setThemePref}
        options={[{ value: 'system', label: t('mobile.theme.system') }, { value: 'light', label: t('mobile.theme.light') }, { value: 'dark', label: t('mobile.theme.dark') }]} />
    </div>
  );
}
