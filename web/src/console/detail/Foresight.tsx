/**
 * AI advisory — the alerts this incident is about to cause, said before they are raised.
 *
 * The bell tells the room what has already happened. This card tells it what is coming and how
 * soon — a sector about to lose its last ambulance, a queue about to produce a second
 * collision, more callers about to phone the same crash, Civil Defence about to be needed —
 * each with the numbers behind it and what would head it off (server/services/foresight.js).
 *
 * It re-reads as the story moves, so it CHANGES in front of the room: when a 999 caller says a
 * driver is trapped, "Civil Defence will be asked to attend" appears here, highlighted.
 *
 * Rules over live state, not a trained model — it says so, and it carries no confidence
 * number it could not justify.
 */

import { useEffect, useRef, useState } from 'react';
import { CircleCheck, Lightbulb, TrendingUp } from 'lucide-react';
import type { ForecastItem } from '../../lib/types';
import { t } from '../../lib/i18n';
import { useForecast } from '../../lib/stores/calls';
import { useNow } from '../../lib/stores/now';
import { MlPrediction } from '../../shared/source/MlPrediction';
import './calls.scss';

/** Likelihood → i18n key, resolved with t() at render time. */
const LIKELIHOOD: Record<ForecastItem['likelihood'], string> = { likely: 'foresight.likely', possible: 'foresight.possible', on_track: 'foresight.onTrack' };

function whenText(i: ForecastItem, now: number): string {
  if (i.likelihood === 'on_track') return t('foresight.noAlert');
  if (i.raised) return t('foresight.nowRaised');
  if (!i.expectedAt) return i.when ?? t('foresight.whenItHappens');
  const sec = Math.round((Date.parse(i.expectedAt) - now) / 1000);
  if (sec <= 10) return t('foresight.aboutNow');
  if (sec < 90) return t('foresight.inSec', { n: Math.round(sec / 10) * 10 });
  return t('foresight.inMin', { n: Math.round(sec / 60) });
}

export function Foresight({ incidentRef }: { incidentRef: string }) {
  const { data } = useForecast(incidentRef);
  const now = useNow();

  // What has just appeared since the last read is highlighted for a few seconds.
  const seen = useRef<Set<string> | null>(null);
  const [fresh, setFresh] = useState<Record<string, true>>({});
  const items = data?.value.items;
  useEffect(() => {
    if (!items) return undefined;
    const keys = items.map((i) => i.key);
    if (seen.current === null) { seen.current = new Set(keys); return undefined; }
    const added = keys.filter((k) => !seen.current!.has(k));
    for (const k of keys) seen.current.add(k);
    if (!added.length) return undefined;
    setFresh((f) => ({ ...f, ...Object.fromEntries(added.map((k) => [k, true as const])) }));
    const timer = setTimeout(() => setFresh((f) => { const n = { ...f }; for (const k of added) delete n[k]; return n; }), 7000);
    return () => clearTimeout(timer);
  }, [items]);

  if (!data || data.value.closed) return null;
  const { headline, items: list } = data.value;
  if (!list.length) return null;

  return (
    <section className="dtl-sec fsight">
      <h4 className="dtl-sec__title">
        <TrendingUp aria-hidden /> {t('foresight.title')}
        <span className="fsight__head">{headline}</span>
      </h4>
      <p className="dtl-sec__lede">{t('foresight.lede')}</p>
      <MlPrediction ml={data.value.ml} />
      <ul className="fsight__list">
        {list.map((i) => (
          <li key={i.key} className={`fsight__item${fresh[i.key] ? ' is-new' : ''}`} data-tone={i.tone} data-likelihood={i.likelihood}>
            <div className="fsight__top">
              <span className="fsight__when">{whenText(i, now)}</span>
              <span className="fsight__chip">{fresh[i.key] ? t('foresight.new') : ''}{t(LIKELIHOOD[i.likelihood])}</span>
            </div>
            <strong>{i.likelihood === 'on_track' && <CircleCheck aria-hidden />}{i.title}</strong>
            <p>{i.detail}</p>
            {i.basis.length > 0 && (
              <dl className="fsight__basis">
                {i.basis.map((b) => <div key={b.label}><dt>{b.label}</dt><dd>{b.value}</dd></div>)}
              </dl>
            )}
            {i.suggest && <div className="fsight__suggest"><Lightbulb aria-hidden /> {i.suggest}</div>}
          </li>
        ))}
      </ul>
      <p className="dtl-sec__note">{data.caveats.join(' · ')}</p>
    </section>
  );
}
