/**
 * The line under a page's filter bar that says where every figure on it came from: the
 * Astrikos Studio flow that computed them (with a link to it in Studio), or ERSS and why.
 * A page made of several requests passes each one's provenance.
 */

import { BrainCircuit, ExternalLink, Server } from 'lucide-react';
import { t } from '../../lib/i18n';
import { hhmm, sourceExplanation } from './explain';
import type { Provenance } from '../../lib/types';
import './sourceTag.scss';

export function SourceLine({ items }: { items: Array<Provenance | null | undefined> }) {
  const all = items.filter((p): p is Provenance => Boolean(p));
  if (!all.length) return null;
  const studio = all.filter((p) => p.source === 'studio');
  const erss = all.filter((p) => p.source !== 'studio');
  const first = studio[0] ?? all[0];
  const name = first.name ?? 'Astrikos Studio';
  const link = all.find((p) => p.link)?.link ?? null;
  // The oldest of the answers: the page is as fresh as its stalest panel.
  const time = hhmm(studio.map((p) => p.computedAt ?? '').filter(Boolean).sort()[0]);
  const deliberate = erss.length > 0 && erss.every((p) => p.reason === 'local-mode' || p.reason === 'scoped-view');

  const text = !erss.length
    ? t('source.line.studio', { name, time })
    : studio.length
      ? t('source.line.mixed', { n: studio.length, total: all.length, name, reason: sourceExplanation(erss[0]) })
      : t('source.line.erss', { reason: sourceExplanation(erss[0]) });
  const tone = !erss.length ? 'is-studio' : deliberate ? 'is-erss' : 'is-fallback';

  return (
    <div className={`source-line ${tone}`} role="note">
      {erss.length ? <Server aria-hidden /> : <BrainCircuit aria-hidden />}
      <span>{text}</span>
      {first.flow && <code className="source-line__flow">{first.flow}</code>}
      {link && (
        <a className="source-line__open" href={link} target="_blank" rel="noopener noreferrer">
          {t('source.line.open')} <ExternalLink aria-hidden />
        </a>
      )}
    </div>
  );
}
