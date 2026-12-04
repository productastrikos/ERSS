/**
 * What a person can do about an alert an EDGE DEVICE raised (server services/ingest.js), and
 * the labels that keep a booth demonstration honest. Shared by the detection panel and the
 * incident rail, so both say the same thing in the same words.
 *
 *   StopAlertButton   "Stop alert — not a real incident": pick why, and the detection ends
 *                     (or the incident closes as a false alarm and the ambulance stands down).
 *                     Held by `incident.close` — the dispatcher, duty officer and admin.
 *   StoppedNote       who stopped it, why and when
 *   DemoBanner        DEMO MODE: the fall was played on a screen in front of the camera
 *   FallFeedback      "Was this a real fall?" on a closed edge incident — for the next training round
 */

import { useState } from 'react';
import { Loader2, MonitorPlay, OctagonX, ThumbsDown, ThumbsUp } from 'lucide-react';
import { api } from '../../lib/api';
import { t } from '../../lib/i18n';
import { timeSec } from '../../lib/format';
import { useCan } from '../../lib/stores/session';
import { toast } from '../../lib/stores/toast';
import { Button, Modal } from '../../shared/ui';
import type { EdgeDemo, EdgeStop, EdgeStopReason } from '../../lib/types';
import './edgeActions.scss';

const REASONS: EdgeStopReason[] = ['person_fine', 'not_a_fall', 'demo_or_test', 'duplicate'];

export function StopAlertButton({ detectionId, incidentRef, block = false }: {
  detectionId?: string | null;
  /** Given: stop the incident (and stand down its ambulance). Else: the detection. */
  incidentRef?: string | null;
  block?: boolean;
}) {
  const can = useCan('incident.close');
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<EdgeStopReason | null>(null);
  if (!can || (!detectionId && !incidentRef)) return null;

  const stop = async (reason: EdgeStopReason) => {
    setBusy(reason);
    try {
      const out = incidentRef
        ? await api.edge.stopIncident(incidentRef, reason)
        : await api.edge.stopDetection(detectionId as string, reason);
      toast({ level: 'success', title: out.incidentRef ? t('edge.stop.doneIncident', { ref: out.incidentRef }) : t('edge.stop.done') });
      setOpen(false);
    } catch (err) {
      toast({ level: 'danger', title: t('edge.stop.failed'), body: (err as Error).message });
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <Button size="sm" variant="danger" block={block} onClick={() => setOpen(true)}>
        <OctagonX aria-hidden /> {t('edge.stop.button')}
      </Button>
      <Modal open={open} onClose={() => setOpen(false)} width={440}
             title={t('edge.stop.title')}
             subtitle={t(incidentRef ? 'edge.stop.bodyIncident' : 'edge.stop.bodyDetection')}
             footer={<Button size="sm" variant="ghost" onClick={() => setOpen(false)}>{t('common.cancel')}</Button>}>
        <div className="edge-stop__reasons" role="group" aria-label={t('edge.stop.why')}>
          {REASONS.map((r) => (
            <button key={r} type="button" className="edge-stop__reason" disabled={busy != null} onClick={() => void stop(r)}>
              {busy === r && <Loader2 className="u-spin" aria-hidden />}
              {t(`edge.stop.reason.${r}`)}
            </button>
          ))}
        </div>
      </Modal>
    </>
  );
}

export function StoppedNote({ stopped }: { stopped: EdgeStop }) {
  const who = stopped.by.edge ? t('edge.stop.byDevice') : `${stopped.by.name} (${stopped.by.role})`;
  return (
    <div className="edge-stopped" role="status">
      <div className="edge-stopped__title"><OctagonX aria-hidden /> {t('edge.stop.stopped')}</div>
      <div className="edge-stopped__meta">
        {t(`edge.stop.reason.${stopped.reason}`)} · {who} · {timeSec(stopped.at)}
        {stopped.note ? ` · ${stopped.note}` : ''}
      </div>
    </div>
  );
}

export function DemoBanner({ demo }: { demo: EdgeDemo }) {
  const source = demo.source === 'screen_detected'
    ? (demo.confidence != null ? t('edge.demo.autoPct', { pct: Math.round(demo.confidence * 100) }) : t('edge.demo.auto'))
    : t('edge.demo.manual');
  return (
    <div className="edge-demo" role="note">
      <MonitorPlay aria-hidden />
      <div>
        <strong>{t('edge.demo.banner')}</strong>
        <span>{source} · {t('edge.demo.runs')}{demo.note ? ` · ${demo.note}` : ''}</span>
      </div>
    </div>
  );
}

export function FallFeedback({ incidentRef }: { incidentRef: string }) {
  const [answer, setAnswer] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const send = (real: boolean) => {
    setBusy(true);
    api.edge.feedback(incidentRef, real)
      .then(() => setAnswer(real))
      .catch((err: Error) => toast({ level: 'danger', title: t('edge.stop.failed'), body: err.message }))
      .finally(() => setBusy(false));
  };
  return (
    <div className="edge-feedback">
      <span>{answer == null ? t('edge.feedback.q') : t('edge.feedback.thanks')}</span>
      {answer == null && (
        <span className="edge-feedback__btns">
          <button type="button" disabled={busy} onClick={() => send(true)}><ThumbsUp aria-hidden /> {t('common.yes')}</button>
          <button type="button" disabled={busy} onClick={() => send(false)}><ThumbsDown aria-hidden /> {t('common.no')}</button>
        </span>
      )}
    </div>
  );
}
