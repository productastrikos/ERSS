/**
 * What the dashboard's download buttons hand to the report studio — each one the data the
 * card is showing, as a document (shared/report/doc.ts tableDoc).
 */

import type { FeedItem, Incident, LiveSummary } from '../../../lib/types';
import { t } from '../../../lib/i18n';
import { gstTime, mmss, tableDoc, type ReportDoc, type Tone } from '../../../shared/report/doc';

const pct = (v: number | null | undefined) => (v == null ? '—' : `${Math.round(v)}%`);

export function todayDoc(summary: LiveSummary | null, by: string | null): ReportDoc {
  const k = summary?.kpi;
  const f = summary?.fleet;
  const ai = summary?.aiDispatch;
  const a = summary?.active;
  return tableDoc({
    key: 'daily-summary',
    eyebrow: t('dash.exp.todayEyebrow'),
    title: t('dash.exp.todayDocTitle'),
    generatedBy: by,
    facts: [
      { label: t('dash.exp.medianAlertToScene'), value: mmss(k?.responseP50Sec), tone: k?.responseP50Sec != null && k.responseP50Sec <= (k.targetSec ?? 480) ? 'good' : 'warn' },
      { label: t('dash.exp.p90'), value: mmss(k?.responseP90Sec) },
      { label: t('dash.withinTarget'), value: t('dash.exp.withinValue', { pct: pct(k?.withinTargetPct), n: k?.responded ?? 0 }) },
      { label: t('dash.exp.medianAck'), value: mmss(k?.acknowledgeP50Sec) },
      { label: t('dash.exp.meanTurnout'), value: mmss(k?.turnoutMeanSec) },
      { label: t('dash.active'), value: t('dash.exp.liveValue', { total: a?.total ?? 0, waiting: a?.waiting ?? 0 }) },
      { label: t('dash.fleet'), value: f ? t('dash.exp.readyValue', { ready: f.available + f.standby, total: f.total }) : '—' },
      { label: t('dash.ai'), value: ai ? t('dash.exp.aiValue', { n: ai.dispatches, saved: mmss(ai.savedSec), faster: ai.faster }) : '—' },
    ],
    columns: [
      { key: 'hour', label: t('dash.exp.colHour') }, { key: 'n', label: t('detail.kpi.responses'), align: 'right' },
      { key: 'p50', label: t('collab.medianResponse'), align: 'right' }, { key: 'vs', label: t('dash.exp.colVsTarget'), align: 'right' },
    ],
    rows: (summary?.trend ?? []).filter((h) => h.n > 0).map((h) => ({
      hour: `${String(h.hour).padStart(2, '0')}:00`, n: h.n, p50: mmss(h.p50Sec),
      vs: h.p50Sec == null ? '—' : h.p50Sec <= (summary?.targets.P1 ?? 480) ? t('dash.exp.within') : t('dash.exp.over'),
    })),
    tones: (summary?.trend ?? []).filter((h) => h.n > 0).map((h) => (h.p50Sec == null ? null : h.p50Sec <= (summary?.targets.P1 ?? 480) ? 'good' : 'warn') as Tone | null),
    note: t('dash.exp.todayNote'),
  });
}

export function feedDoc(items: FeedItem[], by: string | null): ReportDoc {
  return tableDoc({
    key: 'live-feed',
    eyebrow: t('dash.feed'),
    title: t('dash.exp.feedTitle'),
    generatedBy: by,
    columns: [
      { key: 'ts', label: t('dash.exp.colTime'), width: 0.9 }, { key: 'incident', label: t('dash.exp.colIncident'), width: 1.3 },
      { key: 'priority', label: t('create.priority'), width: 0.6 }, { key: 'where', label: t('filter.group.where'), width: 1.3 }, { key: 'event', label: t('dash.exp.colEvent'), width: 4 },
    ],
    rows: items.map((i) => ({ ts: gstTime(i.ts), incident: i.incidentRef, priority: i.priority ?? '', where: i.zoneName ?? '', event: i.label })),
    tones: items.map((i) => (i.stage === 'closed' ? 'good' : i.stage.startsWith('prealert') ? 'ai' : null)),
  });
}

export function hospitalsDoc(hospitals: LiveSummary['hospitals'], by: string | null): ReportDoc {
  return tableDoc({
    key: 'emergency-departments',
    eyebrow: t('dash.hospitals'),
    title: t('dash.exp.hospTitle'),
    generatedBy: by,
    columns: [
      { key: 'name', label: t('partner.hospital.title'), width: 3 }, { key: 'beds', label: t('partner.hospital.beds'), align: 'right' }, { key: 'occupied', label: t('dash.exp.colOccupied'), align: 'right' },
      { key: 'pct', label: t('map.bms.occupancy'), align: 'right' }, { key: 'inbound', label: t('dash.exp.colInbound'), align: 'right' }, { key: 'status', label: t('dash.exp.colStatus') },
    ],
    rows: hospitals.map((h) => ({ name: h.name, beds: h.edBeds, occupied: h.edOccupied, pct: pct(h.occupancyPct), inbound: h.inbound, status: h.onDiversion ? t('partner.hospital.onDiversion') : t('exec.open') })),
    tones: hospitals.map((h) => (h.onDiversion || (h.occupancyPct ?? 0) >= 90 ? 'bad' : (h.occupancyPct ?? 0) >= 75 ? 'warn' : 'good')),
    note: t('dash.exp.hospNote'),
    classification: t('common.simulated'),
  });
}

export function liveDoc(incidents: Incident[], by: string | null): ReportDoc {
  return tableDoc({
    key: 'live-responses',
    eyebrow: t('dash.responses'),
    title: t('dash.exp.liveTitle'),
    generatedBy: by,
    columns: [
      { key: 'ref', label: t('dash.exp.colIncident'), width: 1.3 }, { key: 'priority', label: t('create.priority'), width: 0.6 }, { key: 'kind', label: t('map.field.kind'), width: 1.4 },
      { key: 'where', label: t('filter.group.where'), width: 1.4 }, { key: 'reported', label: t('dash.exp.colReported'), width: 1 }, { key: 'unit', label: t('detail.inc.col.ambulance'), width: 1.2 }, { key: 'state', label: t('dash.exp.colStage'), width: 1 },
    ],
    rows: incidents.map((i) => ({
      ref: i.ref, priority: i.priority, kind: t(`kind.${i.kind}`), where: i.zoneName ?? '', reported: gstTime(i.reportedAt),
      unit: i.primary?.callsign ?? t('common.notSent'), state: i.primary ? t(`asg.state.${i.primary.state}`) : t('sla.pending'),
    })),
    tones: incidents.map((i) => (i.priority === 'P1' ? 'bad' : i.primary ? null : 'warn')),
  });
}
