/** Where a figure came from, in words — SourceTag's tooltip and the status bar's list. */

import { t, dateLocale } from '../../lib/i18n';
import type { Provenance } from '../../lib/types';

export const hhmm = (iso: string | null | undefined) => (iso
  ? new Intl.DateTimeFormat(dateLocale(), { timeZone: 'Asia/Dubai', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso))
  : '—');

/** The one-line explanation, for the tooltip and the status bar's list. */
export function sourceExplanation(p: Provenance | null | undefined): string {
  if (!p) return '';
  if (p.source === 'studio') return t('source.studioTitle', { name: p.name ?? 'Astrikos Studio', time: hhmm(p.computedAt) });
  const r = p.reason ?? 'not-yet-run';
  const key = `source.reason.${r}`;
  const text = t(key, { time: hhmm(p.studioAt) });
  return text === key ? t('source.reason.other') : text;
}
