/** What the hospital and agency apps share. */

import type { ComponentType } from 'react';
import { ShieldAlert } from 'lucide-react';
import { t } from '../../lib/i18n';
import type { PartnerAlert } from '../../lib/types';
import { Chip } from '../../shared/ui';

const STATE_TONE: Record<string, 'danger' | 'warning' | 'accent' | 'success' | 'neutral'> = {
  alerted: 'danger',
  heads_up: 'warning',
  prealerted: 'danger',
  acknowledged: 'accent',
  enroute: 'accent',
  onscene: 'success',
  arrived: 'success',
  controlled: 'success',
  handed_over: 'neutral',
  stood_down: 'neutral',
};

export function StateChip({ state }: { state: string }) {
  return <Chip tone={STATE_TONE[state] ?? 'neutral'}>{t(`partner.state.${state}`)}</Chip>;
}

/** Part of something bigger: said once, above the cards it covers. */
export function ClusterBanner({ alerts }: { alerts: PartnerAlert[] }) {
  const cluster = alerts.find((a) => a.cluster)?.cluster ?? null;
  if (!cluster) return null;
  return (
    <div className="p-banner" role="status" data-level={cluster.level}>
      <ShieldAlert aria-hidden />
      <span>{t('partner.banner', { ref: cluster.ref, n: cluster.incidents, patients: cluster.patients, m: cluster.spreadM })}</span>
    </div>
  );
}

export function TabButton<T extends string>({ current, value, onSelect, icon: Icon, label, badge }: {
  current: T; value: T; onSelect: (t: T) => void; icon: ComponentType<{ 'aria-hidden'?: boolean }>; label: string; badge?: boolean;
}) {
  return (
    <button type="button" aria-current={current === value ? 'page' : undefined} onClick={() => onSelect(value)} className="m-tabs__btn">
      <Icon aria-hidden />
      <span>{label}</span>
      {badge && <span className="m-tabs__badge" aria-hidden />}
    </button>
  );
}
