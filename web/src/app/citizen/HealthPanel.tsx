import { Bluetooth, ChevronRight, Heart, Smartphone, Waves } from 'lucide-react';
import { t } from '../../lib/i18n';
import { Button, Card, Chip, Field, Segmented, SimulatedChip } from '../../shared/ui';
import {
  DEMO_MAX_BPM, DEMO_MIN_BPM, concernShort, formatValue, hasBluetooth, hasPhoneHealth,
  type Finding, type Reading, type Rules, type SourceKind,
} from './health';
import type { HealthMonitor } from './useHealthMonitor';

type Tone = 'good' | 'warn' | 'bad' | 'idle';

function toneOf(m: HealthMonitor): Tone {
  if (m.status !== 'live' || m.finding.state === 'no_data') return 'idle';
  return m.finding.state === 'alert' ? 'bad' : m.finding.state === 'watch' ? 'warn' : 'good';
}

function statusText(m: HealthMonitor): string {
  if (m.status === 'connecting') return t('mobile.live.connecting');
  if (m.status !== 'live') return t('citizen.health.monitorOff');
  const f: Finding = m.finding;
  if (f.state === 'no_data') return t('citizen.health.waiting');
  if (f.state === 'normal') return t('citizen.health.normal', { device: m.deviceName ?? '' });
  if (f.state === 'watch') return t('citizen.health.watch', { concern: concernShort(f.concern), elapsed: f.forSec, need: f.needSec });
  return `${concernShort(f.concern)} · ${formatValue(f.concern, f.value)}`;
}

const liveBpm = (m: HealthMonitor) => (m.status === 'live' && m.finding.state !== 'no_data' ? m.latest?.bpm ?? null : null);

/** Home: the one line that says the monitor is running, and how the heart is doing. */
export function VitalsStrip({ monitor, onOpen }: { monitor: HealthMonitor; onOpen: () => void }) {
  const bpm = liveBpm(monitor);
  const spo2 = bpm != null ? monitor.latest?.spo2 ?? null : null;
  return (
    <button type="button" className="c-vitals" data-tone={toneOf(monitor)} onClick={onOpen}>
      <span className="c-vitals__heart" data-beating={bpm != null}
            style={bpm ? { animationDuration: `${(60 / bpm).toFixed(2)}s` } : undefined}>
        <Heart aria-hidden />
      </span>
      <span className="c-vitals__main">
        <span className="c-vitals__value">{bpm ?? '—'}<small>BPM</small>{spo2 != null && <em>O₂ {spo2}%</em>}</span>
        <span className="c-vitals__status">{statusText(monitor)}</span>
      </span>
      <span className="c-vitals__side">
        <span className="c-vitals__auto" data-on={monitor.rules.autoSos}>{t(monitor.rules.autoSos ? 'citizen.health.autoSosOn' : 'citizen.health.autoSosOff')}</span>
        {monitor.source === 'demo' && monitor.status === 'live' && <SimulatedChip />}
      </span>
      <ChevronRight aria-hidden className="c-vitals__go" />
    </button>
  );
}

/** Health tab. */
export function HealthPanel({ monitor }: { monitor: HealthMonitor }) {
  const { rules, setRules } = monitor;
  const bpm = liveBpm(monitor);
  const spo2 = bpm != null ? monitor.latest?.spo2 ?? null : null;
  const tone = toneOf(monitor);
  const set = (patch: Partial<Rules>) => setRules({ ...rules, ...patch });

  return (
    <>
      <Card title={t('citizen.health.heartRate')} subtitle={statusText(monitor)} simulated={monitor.source === 'demo' && monitor.status === 'live'}>
        <div className="c-health__now" data-tone={tone}>
          <span className="c-health__heart" data-beating={bpm != null}
                style={bpm ? { animationDuration: `${(60 / bpm).toFixed(2)}s` } : undefined}>
            <Heart aria-hidden />
          </span>
          <span className="c-health__bpm">{bpm ?? '—'}</span>
          <span className="c-health__unit">BPM</span>
          <span className="c-health__spo2">
            <small>{t('citizen.health.bloodOxygen')}</small>
            <b>{spo2 != null ? `${spo2}%` : '—'}</b>
          </span>
        </div>
        <HeartChart readings={monitor.readings} rules={rules} />
        <div className="c-health__legend">
          <span>{t('citizen.health.last2min')}</span>
          <span>{t('citizen.health.limits', { lo: rules.lowBpm, hi: rules.highBpm })}</span>
        </div>
      </Card>

      {monitor.scenario && (
        <Card title={t('citizen.health.simulate')} subtitle={t('citizen.health.simulateSub')} actions={<SimulatedChip />}>
          <div className="c-health__dial">
            <span className="c-health__dialhead">
              <span>{t('citizen.health.dialLabel')}</span>
              <b>{monitor.demoBpm} BPM</b>
            </span>
            <input type="range" min={DEMO_MIN_BPM} max={DEMO_MAX_BPM} step={1} value={monitor.demoBpm}
                   aria-label={t('citizen.health.dialLabel')}
                   onChange={(e) => monitor.setDemoBpm?.(e.target.valueAsNumber)} />
            <span className="c-health__dialhint" data-state={dialState(monitor.demoBpm, rules)}>
              {dialHint(monitor.demoBpm, rules)}
            </span>
          </div>
          <div className="c-health__demo">
            <Button variant="danger" onClick={() => monitor.scenario?.('spike')}>{t('citizen.health.spike')}</Button>
            <Button variant="secondary" onClick={() => monitor.scenario?.('low_oxygen')}>{t('citizen.health.lowOxygen')}</Button>
            <Button variant="ghost" onClick={() => monitor.scenario?.('normal')}>{t('citizen.health.backNormal')}</Button>
          </div>
        </Card>
      )}

      <Card title={t('citizen.health.autoSosTitle')}
            subtitle={t('citizen.health.autoSosSub')}>
        <div className="c-health__rules">
          <label className="r-switch">
            <input type="checkbox" checked={rules.autoSos} onChange={(e) => set({ autoSos: e.target.checked })} />
            <span aria-hidden />
            {t('citizen.health.startAuto')}
          </label>
          <div className="c-health__grid">
            <Field label={t('citizen.health.hrAbove')}>
              <input type="number" inputMode="numeric" min={100} max={220} value={rules.highBpm}
                     onChange={(e) => set({ highBpm: clamp(e.target.valueAsNumber, 100, 220, rules.highBpm) })} />
            </Field>
            <Field label={t('citizen.health.hrBelow')}>
              <input type="number" inputMode="numeric" min={25} max={60} value={rules.lowBpm}
                     onChange={(e) => set({ lowBpm: clamp(e.target.valueAsNumber, 25, 60, rules.lowBpm) })} />
            </Field>
            <Field label={t('citizen.health.spo2Below')}>
              <input type="number" inputMode="numeric" min={80} max={95} value={rules.lowSpo2}
                     onChange={(e) => set({ lowSpo2: clamp(e.target.valueAsNumber, 80, 95, rules.lowSpo2) })} />
            </Field>
          </div>
          <div className="c-health__seg">
            <span>{t('citizen.health.forAtLeast')}</span>
            <Segmented ariaLabel={t('citizen.health.forAtLeast')} value={String(rules.sustainSec)}
                       options={[{ value: '10', label: t('mobile.unit.sec', { n: 10 }) }, { value: '20', label: t('mobile.unit.sec', { n: 20 }) }, { value: '60', label: t('mobile.unit.min', { n: 1 }) }, { value: '300', label: t('mobile.unit.min', { n: 5 }) }]}
                       onChange={(v) => set({ sustainSec: Number(v) })} />
          </div>
          <div className="c-health__seg">
            <span>{t('citizen.health.countdown')}</span>
            <Segmented ariaLabel={t('citizen.health.countdown')} value={String(rules.countdownSec)}
                       options={[{ value: '5', label: t('mobile.unit.sec', { n: 5 }) }, { value: '10', label: t('mobile.unit.sec', { n: 10 }) }, { value: '20', label: t('mobile.unit.sec', { n: 20 }) }]}
                       onChange={(v) => set({ countdownSec: Number(v) })} />
          </div>
        </div>
      </Card>

      <Card title={t('citizen.health.sourceTitle')}>
        <div className="c-health__sources">
          <SourceRow monitor={monitor} kind="phone" icon={Smartphone}
                     title={t('citizen.health.phoneData')}
                     body={t('citizen.health.phoneBody')}
                     unavailable={!hasPhoneHealth() ? t('citizen.health.phoneUnavailable') : null} />
          <SourceRow monitor={monitor} kind="bluetooth" icon={Bluetooth}
                     title={t('citizen.health.btTitle')}
                     body={t('citizen.health.btBody')}
                     unavailable={!hasBluetooth() ? t('citizen.health.btUnavailable') : null} />
          <SourceRow monitor={monitor} kind="demo" icon={Waves}
                     title={t('citizen.health.demoSensor')}
                     body={t('citizen.health.demoBody')}
                     unavailable={null} />
        </div>
        {monitor.status === 'error' && monitor.error && <p className="c-health__error">{monitor.error}</p>}
      </Card>

      <p className="c-health__privacy">
        {t('citizen.health.privacy')}
      </p>
    </>
  );
}

/** Where the dialled rate sits against the SOS limits — what the presenter says out loud. */
function dialState(bpm: number, rules: Rules): 'high' | 'low' | 'ok' {
  return bpm >= rules.highBpm ? 'high' : bpm <= rules.lowBpm ? 'low' : 'ok';
}

function dialHint(bpm: number, rules: Rules): string {
  if (!rules.autoSos) return t('citizen.health.dialAutoOff');
  const s = dialState(bpm, rules);
  if (s === 'high') return t('citizen.health.dialAbove', { limit: rules.highBpm, sec: rules.sustainSec });
  if (s === 'low') return t('citizen.health.dialLow', { limit: rules.lowBpm, sec: rules.sustainSec });
  return t('citizen.health.dialBelow', { hi: rules.highBpm, lo: rules.lowBpm });
}

function clamp(v: number, lo: number, hi: number, fallback: number): number {
  return Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : fallback;
}

function SourceRow({ monitor, kind, icon: Icon, title, body, unavailable }: {
  monitor: HealthMonitor; kind: SourceKind; icon: typeof Heart; title: string; body: string; unavailable: string | null;
}) {
  const current = monitor.source === kind;
  const live = current && monitor.status === 'live';
  return (
    <div className="c-source" data-current={current}>
      <Icon aria-hidden className="c-source__icon" />
      <div className="c-source__text">
        <strong>{title}</strong>
        <span>{live && monitor.deviceName && kind === 'bluetooth' ? monitor.deviceName : body}</span>
      </div>
      {live ? (
        <Chip tone="success">{t('citizen.health.connected')}</Chip>
      ) : unavailable ? (
        <span className="c-source__na">{unavailable}</span>
      ) : (
        <Button size="sm" variant={current ? 'primary' : 'secondary'}
                loading={current && monitor.status === 'connecting'}
                onClick={() => void monitor.connect(kind)}>
          {t('citizen.health.connect')}
        </Button>
      )}
    </div>
  );
}

const WINDOW_MS = 120_000;
const Y_MIN = 30;
const Y_MAX = 200;

/** The last two minutes against the two limits. Gaps in the readings stay gaps. */
function HeartChart({ readings, rules }: { readings: Reading[]; rules: Rules }) {
  const last = readings[readings.length - 1];
  if (!last) return <div className="c-chart c-chart--empty">{t('citizen.health.noReadings')}</div>;

  const W = 300;
  const H = 110;
  const x = (ts: number) => W - ((last.ts - ts) / WINDOW_MS) * W;
  const y = (v: number) => H - ((Math.min(Y_MAX, Math.max(Y_MIN, v)) - Y_MIN) / (Y_MAX - Y_MIN)) * H;

  const runs: string[] = [];
  let run: string[] = [];
  let prev: Reading | null = null;
  for (const r of readings) {
    if (last.ts - r.ts > WINDOW_MS) continue;
    if (r.bpm == null || (prev && r.ts - prev.ts > 6000)) {
      if (run.length > 1) runs.push(run.join(' '));
      run = [];
    }
    if (r.bpm != null) run.push(`${x(r.ts).toFixed(1)},${y(r.bpm).toFixed(1)}`);
    prev = r;
  }
  if (run.length > 1) runs.push(run.join(' '));

  return (
    <svg className="c-chart" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img"
         aria-label={t('citizen.health.chartLabel', { bpm: last.bpm ?? t('citizen.health.unknown') })}>
      <line className="c-chart__limit" x1={0} x2={W} y1={y(rules.highBpm)} y2={y(rules.highBpm)} vectorEffect="non-scaling-stroke" />
      <line className="c-chart__limit" x1={0} x2={W} y1={y(rules.lowBpm)} y2={y(rules.lowBpm)} vectorEffect="non-scaling-stroke" />
      {runs.map((pts, i) => <polyline key={i} className="c-chart__line" points={pts} vectorEffect="non-scaling-stroke" />)}
    </svg>
  );
}
