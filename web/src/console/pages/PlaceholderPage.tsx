/**
 * A page that has not been built yet.
 *
 * It says so plainly, names the pillar it will serve and the build phase it lands in.
 * A designed "not built yet" is honest; a half-built screen full of zeros is not, and
 * in front of an evaluator the second is much worse.
 */

import { Hammer } from 'lucide-react';
import { t } from '../../lib/i18n';
import { Card, EmptyState, Chip } from '../../shared/ui';

export function PlaceholderPage({ title, pillar, phase }: {
  title: string; pillar: string; phase: string;
}) {
  return (
    <div className="page">
      <div className="page__head">
        <div>
          <h2 className="page__title">{title}</h2>
          <div className="page__sub">{pillar}</div>
        </div>
        <div className="page__actions">
          <Chip tone="warning">{t('placeholder.notBuilt')}</Chip>
        </div>
      </div>

      <Card>
        <EmptyState
          icon={<Hammer aria-hidden />}
          title={t('placeholder.scheduled', { title, phase })}
          body={t('placeholder.body')}
        />
      </Card>
    </div>
  );
}
