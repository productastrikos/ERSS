/**
 * The status bar's "Analytics" item: whether the console's analytic figures are coming from
 * Astrikos Studio or from ERSS's own fallback (server/services/analyticsSource.js). Hover
 * for each value's source; it changes the moment a value switches (`analytics:source`).
 * Hidden for roles that cannot see analytics, and before anything has been computed.
 */

import { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { t } from '../../lib/i18n';
import { onSocket } from '../../lib/socket';
import type { AnalyticsSources } from '../../lib/types';
import { Dot } from '../../shared/ui';
import { sourceExplanation } from '../../shared/source/explain';

export function AnalyticsStatus() {
  const [s, setS] = useState<AnalyticsSources | null>(null);

  useEffect(() => {
    let alive = true;
    const load = () => api.analyticsSources().then((d) => alive && setS(d)).catch(() => alive && setS(null));
    void load();
    const every = setInterval(load, 30_000);
    const off = onSocket('analytics:source', () => void load());
    return () => { alive = false; clearInterval(every); off(); };
  }, []);

  if (!s || s.overall === 'unknown') return null;
  const served = Object.values(s.features).filter((f) => f.source);
  const label = s.overall === 'studio' ? t('status.analytics.studio')
    : s.overall === 'erss' ? t('status.analytics.erss')
      : t('status.analytics.mixed', { n: s.onStudio, total: served.length });
  const title = served.map((f) => t('status.analytics.title', {
    label: f.label,
    state: sourceExplanation(f.source === 'studio'
      ? { source: 'studio', name: f.studio, computedAt: f.lastStudioAt }
      : { source: 'erss', reason: f.reason, studioAt: f.lastStudioAt }),
  })).join('\n');

  return (
    <>
      <span className="shell-status__sep">|</span>
      <span title={title}>
        <Dot tone={s.overall === 'studio' ? 'success' : s.overall === 'mixed' ? 'warning' : 'neutral'} />
        {' '}{label}
      </span>
    </>
  );
}
