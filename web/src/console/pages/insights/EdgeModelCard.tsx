/**
 * "Improve the model" — the edge AI's learning loop, as a PREVIEW (labelled so).
 *
 *   Teach the model your site   historical footage or past incident records, dropped here,
 *                               are queued in THIS browser only — nothing is uploaded in the demo
 *   What your decisions say     real counts: edge incidents confirmed vs stopped as a false
 *                               alarm, operators' "was this a real fall?" answers (GET /api/edge/model)
 *   Site calibration            camera height and thresholds, from the device's live heartbeat
 *   Request retraining          says how it really works: offline, with the customer's data team
 */

import { useEffect, useRef, useState, type DragEvent } from 'react';
import { BrainCircuit, FileUp, RefreshCw, X } from 'lucide-react';
import { api } from '../../../lib/api';
import { t } from '../../../lib/i18n';
import { useEdgeDevices } from '../../../lib/stores/live';
import { toast } from '../../../lib/stores/toast';
import { Button, Card, Chip } from '../../../shared/ui';
import type { EdgeModelFeedback } from '../../../lib/types';
import './edgeModel.scss';

const kb = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`);
const num = (v: number | null | undefined, digits = 1) => (v == null ? null : Number.isInteger(v) ? String(v) : v.toFixed(digits));

export function EdgeModelCard() {
  const devices = useEdgeDevices();
  const [stats, setStats] = useState<EdgeModelFeedback | null>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let live = true;
    const load = () => api.edge.model().then((s) => { if (live) setStats(s); }).catch(() => { /* the counters stay empty */ });
    void load();
    const timer = setInterval(load, 30_000);
    return () => { live = false; clearInterval(timer); };
  }, []);

  if (!devices.length) return null;

  const add = (list: FileList | null) => {
    if (!list?.length) return;
    setFiles((prev) => [...prev, ...Array.from(list)].slice(0, 20));
  };
  const onDrop = (e: DragEvent<HTMLDivElement>) => { e.preventDefault(); setOver(false); add(e.dataTransfer.files); };

  // The first camera with a live heartbeat says what the device runs with.
  const cam = devices.flatMap((d) => d.cameras).find((c) => c.calibration || c.kinematics?.thresholds) ?? devices[0]?.cameras[0] ?? null;
  const cal = cam?.calibration ?? null;
  const th = cam?.kinematics?.thresholds ?? null;
  const calRows = [
    { k: 'edge.model.cal.height', v: num(cal?.cameraHeightM), unit: 'edge.model.cal.heightV' },
    { k: 'edge.model.cal.still', v: num(cal?.stillThresholdSec), unit: 'edge.model.cal.stillV' },
    { k: 'edge.model.cal.fall', v: num(th?.fallDescentHps), unit: 'edge.model.cal.fallV' },
    { k: 'edge.model.cal.flat', v: num(th?.flatAngleDeg, 0), unit: 'edge.model.cal.flatV' },
  ].filter((r) => r.v != null);
  const ended = stats ? stats.beforeIncident.stopped + stats.beforeIncident.gotUp + stats.beforeIncident.withdrawn : 0;

  return (
    <Card
      className="edge-model"
      title={<><BrainCircuit aria-hidden /> {t('edge.model.title')}</>}
      subtitle={t('edge.model.lede')}
      actions={<Chip tone="info">{t('edge.model.preview')}</Chip>}
    >
      <div className="edge-model__grid">
        <section>
          <h4>{t('edge.model.teach')}</h4>
          <div
            className={`edge-model__drop${over ? ' is-over' : ''}`}
            onDragOver={(e) => { e.preventDefault(); setOver(true); }}
            onDragLeave={() => setOver(false)}
            onDrop={onDrop}
          >
            <FileUp aria-hidden />
            <strong>{t('edge.model.drop')}</strong>
            <span>{t('edge.model.dropHint')}</span>
            <Button size="sm" variant="secondary" onClick={() => input.current?.click()}>{t('edge.model.choose')}</Button>
            <input ref={input} type="file" multiple hidden accept="video/*,image/*,.csv,.json,.pdf,.xlsx"
                   onChange={(e) => { add(e.currentTarget.files); e.currentTarget.value = ''; }} />
          </div>
          {files.length > 0 && (
            <>
              <ul className="edge-model__files">
                {files.map((f, i) => (
                  <li key={`${f.name}:${i}`}>
                    <span className="edge-model__fname">{f.name}</span>
                    <span className="edge-model__fsize">{kb(f.size)}</span>
                    <button type="button" aria-label={t('edge.model.remove')} onClick={() => setFiles((p) => p.filter((_, j) => j !== i))}><X aria-hidden /></button>
                  </li>
                ))}
              </ul>
              <p className="edge-model__note">{t('edge.model.queued')}</p>
            </>
          )}
        </section>

        <section>
          <h4>{t('edge.model.feedback')}</h4>
          <dl className="edge-model__stats">
            <div><dt>{t('edge.model.confirmed')}</dt><dd className="numeric">{stats?.confirmed ?? '—'}</dd></div>
            <div><dt>{t('edge.model.stopped')}</dt><dd className="numeric">{stats?.stopped ?? '—'}</dd></div>
            <div><dt>{t('edge.model.endedEarly')}</dt><dd className="numeric">{stats ? ended : '—'}</dd></div>
            <div><dt>{t('edge.model.answers')}</dt><dd className="numeric">{stats ? t('edge.model.answersValue', { yes: stats.feedback.real, no: stats.feedback.notReal }) : '—'}</dd></div>
          </dl>

          <h4>{t('edge.model.calibration')}</h4>
          {calRows.length ? (
            <dl className="edge-model__stats">
              {calRows.map((r) => <div key={r.k}><dt>{t(r.k)}</dt><dd className="numeric">{t(r.unit, { n: r.v as string })}</dd></div>)}
              {cam?.privacy?.faceBlur && <div><dt>{t('edge.model.privacy')}</dt><dd>{t('edge.model.faceBlur')}</dd></div>}
            </dl>
          ) : <p className="edge-model__note">{t('edge.model.cal.none')}</p>}

          <Button size="sm" variant="secondary" onClick={() => toast({ level: 'info', title: t('edge.model.retrain'), body: t('edge.model.retrainToast') })}>
            <RefreshCw aria-hidden /> {t('edge.model.retrain')}
          </Button>
        </section>
      </div>
    </Card>
  );
}
