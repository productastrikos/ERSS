/**
 * Where a figure came from — Astrikos Studio, or ERSS computing it itself
 * (server/services/analyticsSource.js, server/services/studioInsights.js). Shown beside every
 * analytic value that Studio can compute, so the room can always tell which it is looking at,
 * and why. When the figure's Studio flow is known, the tag opens it in Studio.
 */

import { BrainCircuit, ExternalLink, Server } from 'lucide-react';
import { t } from '../../lib/i18n';
import { hhmm, sourceExplanation } from './explain';
import type { Provenance } from '../../lib/types';
import './sourceTag.scss';

export function SourceTag({ p, compact = false }: { p: Provenance | null | undefined; compact?: boolean }) {
  if (!p) return null;
  const studio = p.source === 'studio';
  // ERSS on purpose (set to local, or a zone-scoped view) is not a fallback; say only "ERSS".
  const deliberate = p.reason === 'local-mode' || p.reason === 'scoped-view';
  const label = studio
    ? (compact ? t('source.studioShort') : t('source.studio', { time: hhmm(p.computedAt) }))
    : deliberate ? t('source.erss') : t('source.erssFallback');
  const className = `source-tag ${studio ? 'is-studio' : deliberate ? 'is-erss' : 'is-fallback'}`;
  const title = [sourceExplanation(p), p.flow, p.link ? t('source.openInStudio') : null].filter(Boolean).join('\n');
  const body = (
    <>
      {studio ? <BrainCircuit aria-hidden /> : <Server aria-hidden />}
      {label}
      {p.link ? <ExternalLink aria-hidden className="source-tag__out" /> : null}
    </>
  );
  return p.link
    ? <a className={`${className} is-link`} href={p.link} target="_blank" rel="noopener noreferrer" title={title} onClick={(e) => e.stopPropagation()}>{body}</a>
    : <span className={className} title={title}>{body}</span>;
}
