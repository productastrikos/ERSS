import { availableLocales, LOCALE_LABELS, switchLocaleAndReload, t, useLocale, type Locale } from '../lib/i18n';

/**
 * The language picker. Picking a language reloads the page with ?lang=, so the choice is
 * visible in the URL and survives a refresh.
 *
 *   inline    in the console's header tool row (and on the sign-in card) — it takes its
 *             own place in the layout, so it can never sit over the Government of Dubai
 *             logo in the header's corner tile;
 *   floating  pinned to the corner. No longer used: on the phone apps it sat on the Government
 *             of Dubai logo, so they carry the choice on their More tab and sign-in screen
 *             instead (app/common/MobileChrome.tsx LanguageSetting).
 */
export function LanguageSwitcher({ variant = 'floating' }: { variant?: 'floating' | 'inline' }) {
  const current = useLocale();
  const inline = variant === 'inline';
  return (
    <select
      aria-label={t('lang.label')}
      title={t('lang.label')}
      className={inline ? 'lang-switch lang-switch--inline' : 'lang-switch'}
      value={current}
      onChange={(e) => switchLocaleAndReload(e.target.value as Locale)}
      style={inline ? undefined : {
        position: 'fixed',
        top: 8,
        insetInlineEnd: 8,
        zIndex: 9999,
        padding: '4px 8px',
        borderRadius: 6,
        fontSize: 13,
        background: 'var(--surface-raised, #1b2230)',
        color: 'var(--text-primary, #e6edf3)',
        border: '1px solid var(--border-subtle, #334155)',
        cursor: 'pointer',
      }}
    >
      {availableLocales.map((l) => (
        <option key={l} value={l}>{LOCALE_LABELS[l]}</option>
      ))}
    </select>
  );
}
