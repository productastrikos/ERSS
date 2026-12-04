/**
 * The AI call log — a 999 call, as the AI call-taker handled it.
 *
 * This is the answer to "and when somebody DOES phone it in?". It shows, line by line, what
 * the caller said, what the AI said back, and what the platform did because of it:
 *
 *   linked   the call is about an incident a camera already raised. The AI matches it by
 *            where the handset is and when it rang (one incident, not two), tells the caller
 *            which ambulance is coming and how far, asks what the response still needs, and
 *            checks the answers against the priority already set. No second ambulance.
 *   new      nothing is open there. The AI takes the call as a new emergency: asks the
 *            questions that decide the priority, decides it, opens the incident, hands it to
 *            the dispatch engine and coaches the caller until the crew arrives.
 *
 * Nothing on this card is typed by a person. The caller's words are scripted in this build
 * (and the handset location, and the voice, are simulated — the card says so); the matching,
 * the priority and the dispatch come from the engines (server/services/callTaker.js).
 */

import { useEffect, useRef, useState } from 'react';
import {
  Bot, Camera, Check, CheckCircle2, CircleAlert, Link2, PhoneCall, ShieldAlert, User, X,
} from 'lucide-react';
import type { CallLine, CallRecord } from '../../lib/types';
import { api } from '../../lib/api';
import { t, dateLocale } from '../../lib/i18n';
import { kindText } from '../../lib/feedText';
import { useCan } from '../../lib/stores/session';
import { useNow } from '../../lib/stores/now';
import { useCall, useIncidentCalls } from '../../lib/stores/calls';
import { openDetail } from '../../lib/stores/detail';
import { toast } from '../../lib/stores/toast';
import { Button, Chip, ErrorState, SimulatedChip, Skeleton } from '../../shared/ui';
import './calls.scss';

const gst = (iso: string) => new Date(iso).toLocaleTimeString(dateLocale(), { hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'Asia/Dubai' });
const mmss = (sec: number) => `${Math.floor(sec / 60)}:${String(Math.max(0, Math.round(sec)) % 60).padStart(2, '0')}`;

// ── On an incident's panel ───────────────────────────────────────────────────

/** Every call on this incident, newest last — or nothing when nobody has phoned. */
export function IncidentCalls({ incidentRef }: { incidentRef: string }) {
  const { data: calls } = useIncidentCalls(incidentRef);
  if (!calls?.length) return null;
  return <>{calls.map((c) => <CallCard key={c.id} call={c} />)}</>;
}

/**
 * "Simulate a 999 call" — for a rehearsal or a second take. Only where the person may run the
 * scenario, only while the incident is open, and only until somebody has phoned about it.
 */
export function SimulateCallButton({ incidentRef, open }: { incidentRef: string; open: boolean }) {
  const allowed = useCan('scenario.control');
  const { data: calls } = useIncidentCalls(allowed && open ? incidentRef : null);
  const [busy, setBusy] = useState(false);
  if (!allowed || !open || calls === null || calls.length > 0) return null;
  return (
    <Button size="sm" variant="secondary" loading={busy} onClick={() => {
      setBusy(true);
      api.live.simulateCall({ incidentRef })
        .then(() => toast({ level: 'success', title: t('calllog.onLineTitle'), body: t('calllog.onLineBody') }))
        .catch((err: Error) => toast({ level: 'danger', title: t('calllog.placeFailed'), body: err.message }))
        .finally(() => setBusy(false));
    }}>
      <PhoneCall aria-hidden /> {t('calllog.simulate')}
    </Button>
  );
}

// ── In the detail drawer, before there is an incident ────────────────────────

export function CallDetail({ callId }: { callId: string }) {
  const { data: call, error } = useCall(callId);
  if (!call) return error ? <ErrorState title={t('calllog.notFound')} body={error} /> : <div className="dtl__loading"><Skeleton height={90} /><Skeleton height={260} /></div>;
  return (
    <div className="dtl-inc">
      <CallCard call={call} />
      {call.incidentRef && (
        <button type="button" className="call__open" onClick={() => openDetail({ kind: 'incident', ref: call.incidentRef as string })}>
          {t('calllog.openIncident', { ref: call.incidentRef })}
        </button>
      )}
    </div>
  );
}

// ── The card ─────────────────────────────────────────────────────────────────

export function CallCard({ call }: { call: CallRecord }) {
  const now = useNow();
  const live = call.status === 'live';
  const elapsed = Math.round(((call.endedAt ? Date.parse(call.endedAt) : now) - Date.parse(call.startedAt)) / 1000);

  return (
    <section className={`dtl-sec call${live ? ' is-live' : ''}`} data-mode={call.mode ?? 'pending'}>
      <h4 className="dtl-sec__title">
        <PhoneCall aria-hidden /> {t('calllog.title')}
        {live
          ? <span className="dtl-live"><span aria-hidden /> {t('calllog.liveCall', { time: mmss(Math.max(0, elapsed)) })}</span>
          : <span className="call__ended">{t('calllog.ended', { time: mmss(call.durationSec ?? elapsed) })}</span>}
      </h4>

      <Banner call={call} />

      <Transcript lines={call.transcript} live={live} />

      {call.link && <LinkFactors call={call} />}
      {call.triage && <Decision call={call} />}

      {call.facts && call.facts.length > 0 && (
        <div className="call__block">
          <h5>{t('calllog.understood')}</h5>
          <ul className="call__facts">
            {call.facts.map((f, i) => <li key={`${f.label}:${i}`} data-tone={f.tone ?? 'info'}><span>{f.label}</span><strong>{f.value}</strong></li>)}
          </ul>
        </div>
      )}

      {call.handling.length > 0 && (
        <div className="call__block call__block--handled">
          <h5>{t('calllog.handled')}</h5>
          <ul className="call__handling">
            {call.handling.map((h, i) => (
              <li key={i} data-ok={h.ok}>
                {h.ok ? <CheckCircle2 aria-hidden /> : <CircleAlert aria-hidden />}
                <span>{h.text}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <p className="dtl-sec__note">
        {call.live
          ? <>{t('calllog.liveNote', { method: call.caller.location.method, engine: call.agent?.ready ? `${call.agent.provider} ${call.agent.model}` : t('call.live.rules') })}
              {call.agent && call.agent.grokTurns + call.agent.rulesTurns > 0 && (
                <> {t('calllog.agentTurns', { ai: call.agent.grokTurns, total: call.agent.grokTurns + call.agent.rulesTurns })}</>
              )}</>
          : <><SimulatedChip label={t('calllog.simulatedChip')} /> {t('calllog.simNote', { number: call.caller.number, method: call.caller.location.method })}</>}
      </p>
    </section>
  );
}

/** The one-line verdict, big enough to read on a video wall. */
function Banner({ call }: { call: CallRecord }) {
  if (call.mode === 'linked') {
    return (
      <div className="call__banner call__banner--linked" role="status">
        <Link2 aria-hidden />
        <div>
          <strong>{t('calllog.sameTitle')}</strong>
          <span>{t('calllog.sameBody')}</span>
        </div>
        <div className="call__sources">
          <Chip tone="accent"><Camera aria-hidden /> {t('calllog.camera')}</Chip>
          <Chip tone="accent"><PhoneCall aria-hidden /> {t('calllog.call999')}</Chip>
        </div>
      </div>
    );
  }
  if (call.mode === 'new') {
    return (
      <div className="call__banner call__banner--new" role="status">
        <PhoneCall aria-hidden />
        <div>
          <strong>{t('calllog.newTitle')}</strong>
          <span>{call.incidentRef ? t('calllog.newOpened', { ref: call.incidentRef }) : t('calllog.newAsking')}</span>
        </div>
      </div>
    );
  }
  return (
    <div className="call__banner" role="status">
      <PhoneCall aria-hidden />
      <div><strong>{t('alerts.cat.call')}</strong><span>{t('calllog.incomingBody')}</span></div>
    </div>
  );
}

function Transcript({ lines, live }: { lines: CallLine[]; live: boolean }) {
  const ref = useRef<HTMLOListElement>(null);
  // Tail the newest line inside the transcript's own window, never the panel.
  useEffect(() => {
    const el = ref.current;
    if (!el || el.scrollHeight <= el.clientHeight) return;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    el.scrollTo({ top: el.scrollHeight, behavior: reduced ? 'auto' : 'smooth' });
  }, [lines.length]);

  return (
    <ol className="callog" ref={ref} aria-live="polite" aria-label={t('calllog.transcript')}>
      {lines.map((l) => <Line key={l.id} line={l} />)}
      {live && <li className="callog__typing" aria-hidden><span /><span /><span /></li>}
    </ol>
  );
}

function Line({ line }: { line: CallLine }) {
  if (line.speaker === 'system') {
    return (
      <li className="callog__sys">
        <ShieldAlert aria-hidden />
        <span>{line.text}</span>
        {line.tags.map((tag, i) => <em key={i} data-tone={tag.tone ?? 'info'}>{tag.label}: {tag.value}</em>)}
        <time dateTime={line.ts}>{gst(line.ts)}</time>
      </li>
    );
  }
  const ai = line.speaker === 'ai';
  return (
    <li className={`callog__line callog__line--${line.speaker}`}>
      <span className="callog__who">{ai ? <Bot aria-hidden /> : <User aria-hidden />}{ai ? t('calllog.aiSpeaker') : t('calllog.callerSpeaker')}<time dateTime={line.ts}>{gst(line.ts)}</time></span>
      <p>{line.text}</p>
      {line.tags.length > 0 && (
        <span className="callog__tags">
          {line.tags.map((tag, i) => <em key={i} data-tone={tag.tone ?? 'info'}>{tag.label}: <b>{tag.value}</b></em>)}
        </span>
      )}
    </li>
  );
}

/** Why the AI decided this call was the same incident — every number it used. */
function LinkFactors({ call }: { call: CallRecord }) {
  const link = call.link;
  if (!link) return null;
  return (
    <div className="call__block">
      <h5>{t('calllog.whySame')}</h5>
      <ul className="call__factors">
        {link.factors.map((f) => (
          <li key={f.label} data-ok={f.ok}>
            {f.ok ? <Check aria-hidden /> : <X aria-hidden />}
            <span>{f.label}</span>
            <strong>{f.value}</strong>
            <small>{t('calllog.rule', { rule: f.rule })}</small>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The priority, and the caller's own answers that decided it. */
function Decision({ call }: { call: CallRecord }) {
  const tri = call.triage;
  if (!tri) return null;
  const linked = call.mode === 'linked';
  const verdict = linked
    ? (tri.applied ? t('calllog.verdictRaised', { from: tri.previous ?? '', to: tri.priority }) : t('calllog.verdictStands', { p: tri.priority }))
    : t('calllog.verdictOpened', {
      ref: call.incidentRef ?? t('calllog.theIncident'), kind: kindText(tri.kind, tri.kindLabel), n: tri.patients,
      unit: t(tri.patients === 1 ? 'detail.inc.patient' : 'detail.inc.patients'),
    });
  return (
    <div className="call__block call__decide">
      <h5>{linked ? t('calllog.priorityCheck') : t('calllog.priorityDecided')}</h5>
      <div className="call__decide-head">
        <span className={`prio prio--${tri.priority}`}>{tri.priority}</span>
        <div>
          <strong>{verdict}</strong>
          {!linked && tri.handlingSec != null && <span>{t('calllog.openedInto', { time: mmss(tri.handlingSec) })}</span>}
        </div>
      </div>
      <ul className="call__factors">
        {tri.rules.map((r) => (
          <li key={r.label} data-ok={r.sets !== 'P3'} data-tone={r.sets === 'P1' ? 'bad' : 'warn'}>
            <Check aria-hidden /><span>{r.label}</span><strong>{r.detail}</strong><small>→ {r.sets}</small>
          </li>
        ))}
      </ul>
      <p className="dtl-sec__note">{t('calllog.method', { method: tri.method })}</p>
    </div>
  );
}
