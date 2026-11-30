/**
 * The report as a document — ONE model that the on-screen preview, the PDF and the Excel
 * workbook all render from, so what a person reads before downloading is exactly what they
 * get. Builders turn an incident report (server services/reports.js), a table of data from
 * any screen, or the citizen's own health readings into a `ReportDoc`; `applyEdits` lays a
 * person's edits over it.
 */

import { t, dateLocale } from '../../lib/i18n';
import type { IncidentReport, ReportDraft, VitalsAnalysis, VitalsPoint } from '../../lib/types';

export type Tone = 'good' | 'warn' | 'bad' | 'info' | 'ai';
export type EditKey = 'summary' | 'clinicalNotes' | 'recommendations' | 'notes';
export type DocCell = string | number | null;

export interface DocColumn { key: string; label: string; align?: 'left' | 'right' | 'center'; width?: number }

export type DocSection =
  | { id: string; kind: 'text'; title: string; text: string; edit?: EditKey; placeholder?: string }
  | { id: string; kind: 'facts'; title: string; facts: Array<{ label: string; value: string; tone?: Tone }> }
  | { id: string; kind: 'table'; title: string; columns: DocColumn[]; rows: Array<Record<string, DocCell>>; tones?: Array<Tone | null>; note?: string }
  | { id: string; kind: 'findings'; title: string; items: Array<{ tone: Tone; label?: string; title: string; detail?: string | null }> }
  | { id: string; kind: 'chart'; title: string; series: VitalsPoint[]; caption?: string }
  | { id: string; kind: 'list'; title: string; items: string[]; note?: string };

export interface DataSheet { name: string; columns: DocColumn[]; rows: Array<Record<string, DocCell>> }

export interface ReportDoc {
  /** The file-name stem. */
  key: string;
  kind: 'incident' | 'table' | 'vitals';
  /** What sits above the title: "Incident report", "Data export"… */
  eyebrow: string;
  title: string;
  subtitle: string;
  ref: string | null;
  classification: string | null;
  /** Says the document holds patient information (PDPL) — printed in every footer. */
  confidential: boolean;
  generatedAt: string;
  generatedBy: string | null;
  sections: DocSection[];
  /** Which text fields a person may edit before downloading. */
  edits: EditKey[];
  /** Extra sheets for the Excel workbook — the raw data behind the report. */
  sheets: DataSheet[];
}

export const EDIT_LABEL: Record<EditKey, string> = {
  summary: 'reports.doc.edit.summary', clinicalNotes: 'reports.doc.edit.clinicalNotes', recommendations: 'reports.doc.edit.recommendations', notes: 'reports.doc.edit.notes',
};

// ── Formatting, in Dubai time ────────────────────────────────────────────────

const TZ = 'Asia/Dubai';
export const gstTime = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleTimeString(dateLocale(), { hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: TZ }) : '—';
export const gstDateTime = (iso: string | null | undefined) =>
  iso ? `${new Date(iso).toLocaleDateString(dateLocale(), { day: '2-digit', month: 'short', year: 'numeric', timeZone: TZ })}, ${gstTime(iso)} GST` : '—';
export const gstDate = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleDateString(dateLocale(), { day: '2-digit', month: 'short', year: 'numeric', timeZone: TZ }) : '—';
export const mmss = (sec: number | null | undefined) => {
  if (sec == null || !Number.isFinite(sec)) return '—';
  const s = Math.max(0, Math.round(sec));
  return s >= 3600 ? `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
export const km = (m: number | null | undefined) => (m == null ? '—' : m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(1)} km`);
const list = (xs: string[] | undefined | null) => (xs?.length ? xs.join(', ') : '—');
const stamp = (iso: string) => {
  const d = new Date(new Date(iso).getTime() + 4 * 3600_000).toISOString();
  return `${d.slice(0, 10).replace(/-/g, '')}-${d.slice(11, 16).replace(':', '')}`;
};

// ── Edits ────────────────────────────────────────────────────────────────────

/** A person's edits laid over the drafted document. */
export function applyEdits(doc: ReportDoc, edits: ReportDraft | null | undefined): ReportDoc {
  if (!edits) return doc;
  const hidden = new Set(edits.hidden ?? []);
  let sections = doc.sections
    .filter((s) => !hidden.has(s.id))
    .map((s) => (s.kind === 'text' && s.edit && edits[s.edit] != null ? { ...s, text: edits[s.edit] as string } : s));
  if (doc.edits.includes('notes') && edits.notes?.trim() && !sections.some((s) => s.kind === 'text' && s.edit === 'notes')) {
    sections = [...sections, { id: 'notes', kind: 'text', title: t('reports.doc.edit.notes'), text: edits.notes, edit: 'notes' }];
  }
  return { ...doc, title: edits.title?.trim() || doc.title, sections };
}

/** What a person can change, pre-filled from the document as drafted. */
export function editableFrom(doc: ReportDoc, draft: ReportDraft | null | undefined): ReportDraft {
  const out: ReportDraft = { title: draft?.title ?? doc.title, hidden: draft?.hidden ?? [] };
  for (const k of doc.edits) {
    const s = doc.sections.find((x) => x.kind === 'text' && x.edit === k) as Extract<DocSection, { kind: 'text' }> | undefined;
    out[k] = draft?.[k] ?? s?.text ?? '';
  }
  return out;
}

export const fileName = (doc: ReportDoc, ext: 'pdf' | 'xlsx') =>
  `DCAS-ERSS_${doc.key}_${stamp(doc.generatedAt)}.${ext}`.replace(/[^\w.-]+/g, '-');

// ── Incident report ──────────────────────────────────────────────────────────

const AUDIENCE = {
  full: { eyebrow: 'reports.doc.aud.full', title: (r: IncidentReport) => `${r.incident.priority} ${r.incident.kindLabel} — ${r.incident.ref}`, suffix: 'incident-report' },
  crew: { eyebrow: 'reports.doc.aud.crew', title: (r: IncidentReport) => `${r.incident.kindLabel} — ${r.incident.ref}`, suffix: 'handover-report' },
  citizen: { eyebrow: 'reports.doc.aud.citizen', title: (r: IncidentReport) => t('reports.doc.citizenTitle', { kind: r.incident.kindLabel, date: gstDate(r.incident.reportedAt) }), suffix: 'my-emergency' },
} as const;

const toneOf = (t: string | null | undefined): Tone =>
  t === 'good' ? 'good' : t === 'bad' ? 'bad' : t === 'warn' ? 'warn' : t === 'ai' ? 'ai' : 'info';

function vitalsSections(r: IncidentReport, citizen: boolean): DocSection[] {
  const v = r.vitals;
  if (!v?.series.length) return [];
  const a = v.analysis?.value as VitalsAnalysis | null;
  const out: DocSection[] = [{
    id: 'vitals-chart', kind: 'chart', title: t('reports.doc.wearableTitle'),
    series: v.series,
    caption: t('reports.doc.wearableCaption', { device: v.device ? `${v.device} · ` : '', n: v.series.length, from: gstTime(v.series[0].ts), to: gstTime(v.series[v.series.length - 1].ts) }),
  }];
  if (a) {
    out.push({
      id: 'vitals-facts', kind: 'facts', title: t('reports.doc.vitalsGlance'),
      facts: [
        { label: t('reports.doc.tag.pattern'), value: a.headline, tone: a.severity === 'bad' ? 'bad' : a.severity === 'warn' ? 'warn' : 'good' },
        ...(a.spo2 ? [
          { label: t('reports.doc.spo2Baseline'), value: t('reports.doc.spo2Value', { base: a.spo2.baseline, min: a.spo2.min, time: gstTime(a.spo2.minAt) }), tone: (a.spo2.min < 90 ? 'bad' : a.spo2.min < 94 ? 'warn' : 'good') as Tone },
          { label: t('reports.doc.timeBelow'), value: `${mmss(a.spo2.below90Sec)} / ${mmss(a.spo2.below94Sec)}` },
          { label: t('reports.doc.spo2Fall'), value: t('reports.doc.pctPerMin', { n: a.spo2.maxFallPerMin }) },
        ] : []),
        ...(a.hr ? [
          { label: t('reports.doc.hrBaseline'), value: t('reports.doc.hrValue', { base: a.hr.baseline, max: a.hr.max, time: gstTime(a.hr.maxAt) }), tone: (a.hr.max >= 150 ? 'bad' : a.hr.max >= 120 ? 'warn' : 'good') as Tone },
          { label: t('reports.doc.timeAbove'), value: mmss(a.hr.above120Sec) },
          { label: t('reports.doc.hrRise'), value: t('reports.doc.bpmPerMin', { n: a.hr.maxRisePerMin }) },
        ] : []),
        { label: t('reports.doc.changedFirst'), value: a.sequence.first === 'spo2' ? t('reports.doc.oxygenFirst', { time: mmss(a.sequence.leadSec) }) : a.sequence.first === 'hr' ? t('reports.doc.hrFirst', { time: mmss(a.sequence.leadSec) }) : a.sequence.first === 'together' ? t('reports.doc.together') : '—' },
        { label: t('reports.doc.record'), value: `${t('reports.doc.readingsOver', { n: a.samples, dur: mmss(a.window.durationSec) })}${a.gaps ? ` · ${t(a.gaps > 1 ? 'reports.doc.gapsN' : 'reports.doc.gap1', { n: a.gaps })}` : ''}${a.device ? ` · ${a.device}` : ''}` },
      ],
    });
    out.push({
      id: 'vitals-findings', kind: 'findings', title: t('reports.doc.readingsShow'),
      items: a.findings.map((f) => ({ tone: f.tone, label: f.tone === 'bad' ? t('reports.doc.tag.alert') : f.tone === 'warn' ? t('reports.doc.tag.watch') : f.tone === 'good' ? t('reports.doc.tag.normal') : t('reports.doc.tag.pattern'), title: f.text })),
    });
    if (!citizen && (a.considerations.length || a.prepare.length)) {
      out.push({
        id: 'vitals-considerations', kind: 'list', title: t('reports.doc.forTeam'),
        items: [...a.considerations, ...(a.prepare.length ? [t('reports.doc.haveReady', { items: a.prepare.join(' · ') })] : [])],
        note: v.analysis.caveats.join(' '),
      });
    } else {
      out.push({ id: 'vitals-note', kind: 'list', title: t('reports.doc.aboutReadings'), items: v.analysis.caveats, note: t('reports.doc.shareSummary') });
    }
  }
  return out;
}

export function incidentDoc(r: IncidentReport): ReportDoc {
  const aud = AUDIENCE[r.audience];
  const i = r.incident;
  const citizen = r.audience === 'citizen';
  const full = r.audience === 'full';
  const sections: DocSection[] = [];

  sections.push({ id: 'summary', kind: 'text', title: t('reports.doc.edit.summary'), text: r.narrative, edit: 'summary' });

  sections.push({
    id: 'incident', kind: 'facts', title: t('reports.doc.incident'),
    facts: [
      { label: t('reports.doc.reference'), value: i.ref },
      { label: t('reports.doc.type'), value: `${i.kindLabel}${i.chiefComplaint ? ` — ${i.chiefComplaint}` : ''}` },
      { label: t('filter.priority'), value: i.priority, tone: i.priority === 'P1' ? 'bad' : i.priority === 'P2' ? 'warn' : 'info' },
      { label: t('reports.doc.raisedBy'), value: `${i.sourceLabel}${i.reportedBy ? ` — ${i.reportedBy}` : ''}` },
      { label: t('reports.doc.location'), value: [i.place, i.zoneName].filter((x, k, arr) => x && arr.indexOf(x) === k).join(', ') || '—' },
      ...(!citizen ? [{ label: t('reports.doc.coordinates'), value: `${i.lat.toFixed(5)}, ${i.lng.toFixed(5)}${i.makani ? ` · ${t('reports.doc.makani', { id: i.makani })}` : ''}` }] : []),
      { label: t('reports.doc.reported'), value: gstDateTime(i.reportedAt) },
      { label: t('reports.doc.firstOnScene'), value: gstDateTime(i.firstOnsceneAt) },
      { label: t('detail.inc.closed'), value: i.closedAt ? gstDateTime(i.closedAt) : t('reports.doc.stillOpen') },
      { label: t('reports.doc.outcome'), value: i.outcomeLabel ?? (i.closedAt ? '—' : t('reports.doc.inProgress')) },
      ...(i.patients > 1 ? [{ label: t('reports.doc.patients'), value: String(i.patients) }] : []),
    ],
  });

  // The patient's own record comes early for the crew and the citizen — it is what they need.
  const p = r.patient.profile;
  const patientSection: DocSection | null = p || r.patient.triageTag ? {
    id: 'patient', kind: 'facts', title: citizen ? t('reports.doc.yourProfile') : t('reports.doc.patientRecord'),
    facts: [
      ...(p ? [
        { label: t('reports.doc.bloodGroup'), value: p.bloodGroup || '—' },
        { label: t('reports.doc.allergies'), value: list(p.allergies), tone: (p.allergies?.length ? 'bad' : undefined) as Tone | undefined },
        { label: t('reports.doc.conditions'), value: list(p.conditions) },
        { label: t('reports.doc.medications'), value: list(p.medications) },
        ...(p.emergencyContact?.name ? [{ label: t('reports.doc.emergencyContact'), value: `${p.emergencyContact.name}${p.emergencyContact.phone ? ` · ${p.emergencyContact.phone}` : ''}` }] : []),
      ] : []),
      ...(r.patient.triageTag ? [{ label: t('reports.doc.triageTag'), value: r.patient.triageTag }] : []),
    ],
  } : null;
  if (patientSection && !full) sections.push(patientSection);
  if (!full) sections.push(...vitalsSections(r, citizen));

  if (r.totals.responseSec != null || r.intervals.length) {
    sections.push({
      id: 'response-glance', kind: 'facts', title: t('reports.doc.responseGlance'),
      facts: [
        { label: t('reports.doc.alertToScene'), value: mmss(r.totals.responseSec), tone: r.totals.withinTarget == null ? undefined : r.totals.withinTarget ? 'good' : 'bad' },
        { label: t('reports.doc.priorityTarget', { p: i.priority }), value: t('reports.doc.targetValue', { time: mmss(r.totals.targetSec), state: t(r.totals.withinTarget == null ? 'reports.doc.notYetReached' : r.totals.withinTarget ? 'reports.doc.met' : 'reports.doc.missed') }) },
        ...(r.totals.totalSec != null ? [{ label: t('reports.doc.alertToClear'), value: mmss(r.totals.totalSec) }] : []),
        ...(r.route?.toScene?.distanceM ? [{ label: t('reports.doc.driveScene'), value: `${km(r.route.toScene.distanceM)}${r.route.toScene.sec ? ` ${t('reports.doc.inTime', { time: mmss(r.route.toScene.sec) })}` : ''}` }] : []),
        ...(r.route?.toHospital?.sec ? [{ label: t('reports.doc.driveHospital'), value: r.route.toHospital.distanceM ? `${km(r.route.toHospital.distanceM)} ${t('reports.doc.inTime', { time: mmss(r.route.toHospital.sec) })}` : mmss(r.route.toHospital.sec) }] : []),
      ],
    });
    if (!citizen && r.intervals.length) {
      sections.push({
        id: 'response', kind: 'table', title: t('reports.doc.stageByStage'),
        columns: [
          { key: 'stage', label: t('reports.doc.stage'), width: 3 }, { key: 'from', label: t('reports.doc.startGst'), width: 1.3 }, { key: 'to', label: t('reports.doc.endGst'), width: 1.3 },
          { key: 'sec', label: t('reports.doc.duration'), align: 'right', width: 1 }, { key: 'target', label: t('reports.doc.standard'), align: 'right', width: 1 }, { key: 'result', label: t('reports.doc.result'), width: 1 },
        ],
        rows: r.intervals.map((x) => ({ stage: x.label, from: gstTime(x.from), to: gstTime(x.to), sec: mmss(x.sec), target: x.targetSec == null ? '—' : mmss(x.targetSec), result: x.ok == null ? '—' : x.ok ? t('reports.doc.within') : t('reports.doc.over') })),
        tones: r.intervals.map((x) => (x.ok == null ? null : x.ok ? 'good' : 'warn')),
        note: t('reports.doc.standardsNote'),
      });
    }
  }

  if (r.unit) {
    sections.push({
      id: 'unit', kind: 'facts', title: citizen ? t('reports.doc.ambulanceCame') : t('reports.doc.ambulanceCrew'),
      facts: [
        { label: t('detail.inc.col.ambulance'), value: `${r.unit.callsign} · ${r.unit.ref} · ${r.unit.kind}` },
        ...(r.unit.vehicle ? [{ label: t('detail.unit.model'), value: `${r.unit.vehicle}${r.unit.plate ? ` · ${r.unit.plate}` : ''}` }] : []),
        ...r.unit.crew.map((c) => ({ label: c.title, value: `${c.name} · ${c.staffId}` })),
      ],
    });
  }

  if (r.dispatch) {
    sections.push({
      id: 'dispatch', kind: 'table', title: t('reports.doc.howAiChose'),
      columns: [
        { key: 'rank', label: '#', align: 'right', width: 0.5 }, { key: 'unit', label: t('detail.inc.col.ambulance'), width: 1.6 },
        { key: 'arrival', label: t('reports.doc.predictedArrival'), align: 'right', width: 1.2 }, { key: 'distance', label: t('reports.doc.distance'), align: 'right', width: 1 },
        { key: 'traffic', label: t('reports.doc.trafficDelay'), align: 'right', width: 1 }, { key: 'score', label: t('dispatch.score'), align: 'right', width: 0.8 }, { key: 'chosen', label: t('reports.doc.sent'), width: 0.7 },
      ],
      rows: r.dispatch.alternatives.map((x) => ({
        rank: x.rank, unit: `${x.callsign} (${x.kind})`, arrival: mmss(x.arrivalSec), distance: km(x.distanceM),
        traffic: x.trafficDelaySec ? `+${mmss(x.trafficDelaySec)}` : '—', score: Math.round((x.score ?? 0) * 100) / 100, chosen: x.chosen ? t('reports.doc.sent') : '',
      })),
      tones: r.dispatch.alternatives.map((x) => (x.chosen ? 'good' : null)),
      note: [
        `${t('reports.doc.decision', { by: r.dispatch.by })}${r.dispatch.rank ? t('reports.doc.rankOf', { rank: r.dispatch.rank, of: r.dispatch.of ?? '—' }) : ''}${r.dispatch.confidence != null ? t('reports.doc.confidence', { pct: Math.round(r.dispatch.confidence * 100) }) : ''}.`,
        ...(r.dispatch.predictionErrorSec != null ? [t(r.dispatch.predictionErrorSec > 0 ? 'reports.doc.predEarly' : 'reports.doc.predLate', { time: mmss(Math.abs(r.dispatch.predictionErrorSec)) })] : []),
        ...r.dispatch.notes,
      ].join(' '),
    });
  }

  if (r.hospital) {
    const h = r.hospital;
    sections.push({
      id: 'hospital', kind: 'facts', title: citizen ? t('reports.doc.whereTaken') : t('reports.doc.receivingHospital'),
      facts: [
        { label: t('detail.inc.hospital'), value: `${h.name}${!citizen && h.edLoadPct != null ? ` · ${t('reports.doc.edFull', { pct: h.edLoadPct })}` : ''}` },
        ...(!citizen ? [
          { label: t('reports.doc.prealertSent'), value: h.prealertSentAt ? t('reports.doc.prealertAuto', { time: gstTime(h.prealertSentAt) }) : t('reports.doc.notSent'), tone: (h.prealertSentAt ? 'good' : 'warn') as Tone },
          { label: t('reports.doc.emergencyDept'), value: h.prealertAckAt ? t('reports.doc.ackedSim', { time: gstTime(h.prealertAckAt), bay: h.bay ? ` · ${h.bay}` : '' }) : '—' },
          ...(h.ready.length ? [{ label: t('reports.doc.askedReady'), value: h.ready.join(' · ') }] : []),
          ...(h.etaGivenSec != null ? [{ label: t('reports.doc.etaGiven'), value: `${mmss(h.etaGivenSec)} / ${mmss(h.actualSec)}` }] : []),
        ] : []),
        { label: t('reports.doc.arrivedHospital'), value: gstDateTime(h.arrivedAt) },
      ],
    });
  }

  if (full && patientSection) sections.push(patientSection);
  if (full) sections.push(...vitalsSections(r, false));

  if (!citizen) {
    sections.push({ id: 'clinical', kind: 'text', title: t('reports.doc.edit.clinicalNotes'), text: '', edit: 'clinicalNotes', placeholder: t('reports.doc.clinicalPlaceholder') });
  }

  if (full && r.review.length) {
    sections.push({
      id: 'review', kind: 'findings', title: t('reports.doc.afterAction'),
      items: r.review.map((f) => ({ tone: f.kind === 'good' ? 'good' : f.kind === 'improve' ? 'warn' : 'ai', label: f.kind === 'good' ? t('reports.doc.wentWell') : f.kind === 'improve' ? t('reports.doc.improve') : t('reports.doc.suggest'), title: f.title, detail: f.detail })),
    });
  }
  if (!citizen) {
    sections.push({ id: 'recommendations', kind: 'text', title: t('reports.doc.edit.recommendations'), text: r.recommendations.map((x) => `• ${x}`).join('\n'), edit: 'recommendations', placeholder: t('reports.doc.recoPlaceholder') });
  }

  sections.push({
    id: 'timeline', kind: 'table', title: t('timeline.title'),
    columns: [{ key: 'ts', label: t('reports.doc.timeGst'), width: 1 }, { key: 'event', label: t('reports.doc.event'), width: 5 }],
    rows: r.timeline.map((t) => ({ ts: gstTime(t.ts), event: t.label })),
    tones: r.timeline.map((t) => (t.stage.startsWith('prealert') ? 'ai' : null)),
  });

  if (full && r.aiLog.length) {
    sections.push({
      id: 'aiLog', kind: 'table', title: t('reports.doc.aiLog'),
      columns: [{ key: 'ts', label: t('reports.doc.timeGst'), width: 1 }, { key: 'source', label: t('reports.doc.source'), width: 0.9 }, { key: 'entry', label: t('reports.doc.entry'), width: 5 }],
      rows: r.aiLog.map((l) => ({ ts: gstTime(l.ts), source: l.source === 'crew' ? t('reports.doc.srcCrew') : l.source === 'review' ? t('reports.doc.srcReview') : t('reports.doc.srcConsole'), entry: `${l.title}${l.detail ? ` — ${l.detail}` : ''}` })),
      tones: r.aiLog.map((l) => (l.tone ? toneOf(l.tone) : null)),
    });
  }

  const sheets: DataSheet[] = [
    { name: t('timeline.title'), columns: [{ key: 'ts', label: t('reports.doc.timeGst') }, { key: 'stage', label: t('reports.doc.stage') }, { key: 'event', label: t('reports.doc.event') }], rows: r.timeline.map((t) => ({ ts: gstDateTime(t.ts), stage: t.stage, event: t.label })) },
  ];
  if (r.vitals?.series.length) {
    const t0 = Date.parse(r.vitals.series[0].ts);
    sheets.push({
      name: t('responder.vitals'),
      columns: [{ key: 'ts', label: t('reports.doc.timeGst') }, { key: 'since', label: t('reports.doc.elapsed') }, { key: 'hr', label: t('reports.doc.hrBpm'), align: 'right' }, { key: 'spo2', label: t('reports.doc.spo2Pct'), align: 'right' }],
      rows: r.vitals.series.map((v) => ({ ts: gstDateTime(v.ts), since: mmss((Date.parse(v.ts) - t0) / 1000), hr: v.hr, spo2: v.spo2 })),
    });
  }
  if (r.dispatch?.alternatives.length) {
    sheets.push({
      name: t('reports.doc.sheetDispatch'),
      columns: [{ key: 'rank', label: t('reports.doc.rank') }, { key: 'unit', label: t('detail.inc.col.ambulance') }, { key: 'kind', label: t('reports.doc.type') }, { key: 'arrival', label: t('reports.doc.predictedArrivalS'), align: 'right' }, { key: 'distance', label: t('reports.doc.distanceM'), align: 'right' }, { key: 'traffic', label: t('reports.doc.trafficDelayS'), align: 'right' }, { key: 'score', label: t('dispatch.score'), align: 'right' }, { key: 'chosen', label: t('reports.doc.sent') }],
      rows: r.dispatch.alternatives.map((x) => ({ rank: x.rank, unit: x.callsign, kind: x.kind, arrival: x.arrivalSec, distance: x.distanceM, traffic: x.trafficDelaySec, score: x.score, chosen: x.chosen ? t('common.yes') : '' })),
    });
  }

  return {
    key: `${i.ref}_${aud.suffix}`,
    kind: 'incident',
    eyebrow: t(aud.eyebrow),
    title: aud.title(r),
    subtitle: `${i.sourceLabel} · ${[i.place, i.zoneName].filter(Boolean)[0] ?? t('reports.doc.dubai')} · ${gstDateTime(i.reportedAt)}`,
    ref: i.ref,
    classification: r.classification,
    confidential: Boolean(r.patient.profile || r.vitals),
    generatedAt: r.generatedAt,
    generatedBy: r.generatedBy,
    sections,
    edits: citizen ? ['summary'] : ['summary', 'clinicalNotes', 'recommendations'],
    sheets,
  };
}

// ── Any table of data, from any screen ───────────────────────────────────────

export function tableDoc(o: {
  key: string; title: string; subtitle?: string; eyebrow?: string;
  columns: DocColumn[]; rows: Array<Record<string, DocCell>>; tones?: Array<Tone | null>;
  facts?: Array<{ label: string; value: string; tone?: Tone }>; note?: string;
  generatedBy?: string | null; classification?: string | null; confidential?: boolean;
}): ReportDoc {
  const at = new Date().toISOString();
  return {
    key: o.key,
    kind: 'table',
    eyebrow: o.eyebrow ?? t('reports.doc.dataExport'),
    title: o.title,
    subtitle: o.subtitle ?? t('reports.doc.asAt', { time: gstDateTime(at) }),
    ref: null,
    classification: o.classification ?? null,
    confidential: o.confidential ?? false,
    generatedAt: at,
    generatedBy: o.generatedBy ?? null,
    sections: [
      ...(o.facts?.length ? [{ id: 'facts', kind: 'facts' as const, title: t('reports.doc.atAGlance'), facts: o.facts }] : []),
      { id: 'data', kind: 'table', title: o.title, columns: o.columns, rows: o.rows, tones: o.tones, note: o.note },
    ],
    edits: ['notes'],
    sheets: [],
  };
}

// ── The citizen's own health readings ────────────────────────────────────────

export function vitalsDoc(o: { readings: Array<{ ts: number; bpm: number | null; spo2: number | null }>; device: string | null; person: string | null }): ReportDoc {
  const at = new Date().toISOString();
  const series: VitalsPoint[] = o.readings.map((r) => ({ ts: new Date(r.ts).toISOString(), hr: r.bpm, spo2: r.spo2 }));
  const hr = series.map((s) => s.hr).filter((v): v is number => v != null);
  const sp = series.map((s) => s.spo2).filter((v): v is number => v != null);
  const avg = (xs: number[]) => (xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : null);
  const t0 = series.length ? Date.parse(series[0].ts) : Date.now();
  return {
    key: 'my-health-readings',
    kind: 'vitals',
    eyebrow: t('reports.doc.healthEyebrow'),
    title: `${t('reports.doc.hrSpo2')}${o.person ? ` — ${o.person}` : ''}`,
    subtitle: series.length ? t('reports.doc.readingsRange', { n: series.length, from: gstDateTime(series[0].ts), to: gstTime(series[series.length - 1].ts) }) : t('reports.doc.noReadings'),
    ref: null,
    classification: o.device === 'Demo sensor' ? t('reports.doc.demoSensor') : null,
    confidential: true,
    generatedAt: at,
    generatedBy: o.person,
    sections: [
      { id: 'chart', kind: 'chart', title: t('reports.doc.hrSpo2'), series, caption: t('reports.doc.chartCaption', { device: o.device ?? t('reports.doc.healthMonitor') }) },
      {
        id: 'glance', kind: 'facts', title: t('reports.doc.atAGlance'),
        facts: [
          { label: t('reports.doc.hrMinAvgMax'), value: hr.length ? `${Math.min(...hr)} / ${avg(hr)} / ${Math.max(...hr)} bpm` : '—', tone: hr.length && Math.max(...hr) >= 120 ? 'warn' : undefined },
          { label: t('reports.doc.spo2MinAvgMax'), value: sp.length ? `${Math.min(...sp)} / ${avg(sp)} / ${Math.max(...sp)} %` : '—', tone: sp.length && Math.min(...sp) < 90 ? 'bad' : sp.length && Math.min(...sp) < 94 ? 'warn' : undefined },
          { label: t('reports.doc.device'), value: o.device ?? '—' },
        ],
      },
      { id: 'about', kind: 'list', title: t('reports.doc.aboutReadings'), items: [t('reports.doc.consumerNote')], note: t('reports.doc.shareDoctor') },
    ],
    edits: ['notes'],
    sheets: [{
      name: t('reports.doc.sheetReadings'),
      columns: [{ key: 'ts', label: t('reports.doc.timeGst') }, { key: 'since', label: t('reports.doc.elapsed') }, { key: 'hr', label: t('reports.doc.hrBpm'), align: 'right' }, { key: 'spo2', label: t('reports.doc.spo2Pct'), align: 'right' }],
      rows: series.map((v) => ({ ts: gstDateTime(v.ts), since: mmss((Date.parse(v.ts) - t0) / 1000), hr: v.hr, spo2: v.spo2 })),
    }],
  };
}
