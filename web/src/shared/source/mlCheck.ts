// The line that holds Studio's ML models to account (MlPrediction card, Data sources page).
import { t } from '../../lib/i18n';
import { duration, durationUnit } from '../../lib/format';
import type { MlCheck } from '../../lib/types';

const fmt = (sec: number | null | undefined) => `${duration(sec)} ${durationUnit(sec)}`.trim();

/** "On the last 200 responses: off by 3 min (the average alone: 2.9 min) · right 92% (always "within": 92%)". */
export function checkLine(c: MlCheck) {
  return t('ml.checkLine', {
    n: c.responses, mae: fmt(c.responseMaeSec), base: fmt(c.baselineMaeSec),
    pct: c.withinTargetRightPct ?? '—', basePct: c.baseRatePct,
  });
}
