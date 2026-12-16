/**
 * Astrikos Studio's ML prediction for one incident (server/services/studioPredict.js): the
 * response time its XGBoost model expects and the chance the priority's target is met, from
 * what was known once the ambulance was chosen. On a past incident it sits beside what
 * actually happened, so the model is held to account in front of whoever is looking.
 *
 * ERSS has no ML model of its own: when Studio cannot answer, this says so and nothing else.
 * A model that did no better than the plain baseline on recent responses is held back: its
 * figure is left out and the card says why, with the numbers.
 */

import { BrainCircuit } from 'lucide-react';
import { t } from '../../lib/i18n';
import { duration, durationUnit } from '../../lib/format';
import { hhmm } from './explain';
import type { MlPrediction as Ml } from '../../lib/types';
import { checkLine } from './mlCheck';
import './sourceTag.scss';

const fmt = (sec: number | null | undefined) => `${duration(sec)} ${durationUnit(sec)}`.trim();

export function MlPrediction({ ml, actualSec, withinTarget }: { ml?: Ml | null; actualSec?: number | null; withinTarget?: boolean | null }) {
  if (!ml) return null;
  const p = ml.provenance;
  if (p.source !== 'studio') {
    // Not dispatched yet: nothing to predict, nothing to say.
    if (!p.reason || p.reason === 'not-dispatched') return null;
    return (
      <div className="ml-pred is-none" role="note">
        <BrainCircuit aria-hidden />
        <div>
          <b>{t('ml.title')}</b><span>{t(`ml.reason.${p.reason}`)}</span>
          {ml.check && <small>{checkLine(ml.check)}</small>}
        </div>
      </div>
    );
  }
  const pct = ml.withinTargetPct != null ? Math.round(ml.withinTargetPct) : null;
  const line = ml.responseSec == null
    ? t('ml.lineTargetOnly', { pct: pct ?? '—' })
    : pct == null
      ? t('ml.lineResponseOnly', { resp: fmt(ml.responseSec) })
      : ml.targetSec
        ? t('ml.line', { resp: fmt(ml.responseSec), target: fmt(ml.targetSec), pct })
        : t('ml.lineNoTarget', { resp: fmt(ml.responseSec), pct });
  const held = ml.check && (!ml.check.responsePasses || !ml.check.targetPasses);
  return (
    <div className="ml-pred" role="note" title={ml.execution}>
      <BrainCircuit aria-hidden />
      <div>
        <b>{t('ml.title')}</b>
        <span>{line}</span>
        {actualSec != null && (
          <span className="ml-pred__actual">
            {t('ml.actual', { resp: fmt(actualSec), verdict: withinTarget == null ? '' : withinTarget ? t('ml.within') : t('ml.missed') })}
          </span>
        )}
        {held && <small className="ml-pred__held">{t(!ml.check!.responsePasses ? 'ml.heldResponse' : 'ml.heldTarget')} {checkLine(ml.check!)}</small>}
        <small>{t('ml.by', { model: p.model ?? ml.algorithm ?? 'XGBoost', time: hhmm(p.computedAt) })}</small>
      </div>
    </div>
  );
}
