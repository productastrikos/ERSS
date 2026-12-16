/**
 * A 999 call, live on the dashboard — the conversation typing in as it is said.
 *
 * The call log (console/detail/CallLog.tsx) is the record; this is the moment. When a caller
 * rings about something a camera has already raised, the room should watch the AI find the
 * open incident, tell the caller help is already coming, and add what they say to the job —
 * without anyone opening a panel. So the card arrives by itself with the first line, shows the
 * match the moment it is made, and folds away a little after the call ends.
 *
 * Fed by the `call:update` socket event (server services/callTaker.js `say`), one per line.
 */

import { useEffect, useState } from 'react';
import { Bot, Check, Link2, PhoneCall, Radio, User, X } from 'lucide-react';
import { t } from '../../../lib/i18n';
import { onSocket } from '../../../lib/socket';
import { useNow } from '../../../lib/stores/now';
import { openDetail } from '../../../lib/stores/detail';
import type { CallLine, CallRecord } from '../../../lib/types';
import { SimulatedChip } from '../../ui';

/** How long an ended call stays up, so the room reads how it was handled. */
const LINGER_MS = 14_000;
/** Lines shown — the conversation so far, not the whole transcript. */
const LINES = 5;

const mmss = (sec: number) => `${Math.floor(sec / 60)}:${String(Math.max(0, Math.floor(sec)) % 60).padStart(2, '0')}`;

export function LiveCallCard() {
  const [call, setCall] = useState<CallRecord | null>(null);
  const [closed, setClosed] = useState<string | null>(null);
  const now = useNow();

  useEffect(() => {
    const offs = [
      onSocket('call:update', (c) => setCall((prev) => (!prev || prev.id === c.id || prev.status === 'ended' ? c : prev))),
      onSocket('sim:reset', () => setCall(null)),
    ];
    return () => { for (const off of offs) off(); };
  }, []);

  if (!call || call.id === closed) return null;
  if (call.status === 'ended' && call.endedAt && now - Date.parse(call.endedAt) > LINGER_MS) return null;

  const live = call.status === 'live';
  const lines = call.transcript.slice(-LINES);
  const newest = call.transcript[call.transcript.length - 1]?.id;
  const sec = ((live ? now : Date.parse(call.endedAt ?? call.startedAt)) - Date.parse(call.startedAt)) / 1000;

  return (
    <section className={`livecall${live ? ' is-live' : ''}`} aria-live="polite">
      <header className="livecall__head">
        <PhoneCall aria-hidden />
        <div className="livecall__who">
          <strong>{call.live ? t(live ? 'call.live.title998' : 'call.live.ended998') : t(live ? 'call.live.title' : 'call.live.ended')}</strong>
          <span>{call.caller.number} · {call.caller.language} · {mmss(sec)}</span>
        </div>
        {call.live
          ? <span className="livecall__real" title={call.agent ? t('call.live.agentTitle', { model: call.agent.ready ? call.agent.model : t('call.live.rules') }) : undefined}>{t('call.live.realCaller')}</span>
          : <SimulatedChip />}
        <button type="button" className="livecall__close" aria-label={t('common.close')} onClick={() => setClosed(call.id)}>
          <X aria-hidden />
        </button>
      </header>

      {call.mode === 'linked' && call.link && call.incidentRef && (
        <div className="livecall__link">
          <Link2 aria-hidden />
          <div>
            <strong>{t('call.live.linked', { ref: call.incidentRef })}</strong>
            <span>{t('call.live.linkedBody', { m: call.link.distanceM, s: call.link.apartSec < 120 ? `${call.link.apartSec} s` : `${Math.round(call.link.apartSec / 60)} min` })}</span>
          </div>
        </div>
      )}
      {call.mode === 'new' && (
        <div className="livecall__link is-new"><Radio aria-hidden /><div><strong>{t('call.live.new')}</strong></div></div>
      )}

      <ol className="livecall__lines">
        {lines.map((l) => <Line key={l.id} line={l} typing={live && l.id === newest} />)}
        {live && call.partial && (
          <li className="livecall__line is-caller is-partial"><User aria-hidden /><span>{call.partial}…</span></li>
        )}
      </ol>

      {!live && call.handling.length > 0 && (
        <ul className="livecall__handled">
          {call.handling.slice(0, 4).map((h) => <li key={h.text}><Check aria-hidden /> {h.text}</li>)}
        </ul>
      )}

      {call.incidentRef && (
        <button type="button" className="livecall__open" onClick={() => openDetail({ kind: 'incident', ref: call.incidentRef as string })}>
          {t('call.live.open')}
        </button>
      )}
    </section>
  );
}

function Line({ line, typing }: { line: CallLine; typing: boolean }) {
  const shown = useTyped(line.text, typing);
  const Icon = line.speaker === 'ai' ? Bot : line.speaker === 'caller' ? User : null;
  return (
    <li className={`livecall__line is-${line.speaker}`}>
      {Icon && <Icon aria-hidden />}
      <span>
        {shown}
        {line.tags.length > 0 && shown.length === line.text.length && (
          <span className="livecall__tags">
            {line.tags.map((tag) => <em key={`${tag.label}:${tag.value}`} className={tag.tone ? `is-${tag.tone}` : undefined}>{tag.label}: {tag.value}</em>)}
          </span>
        )}
      </span>
    </li>
  );
}

/** The newest line arrives as speech does — a word at a time — and every older one is whole. */
function useTyped(text: string, typing: boolean): string {
  // Decided once, when the line first appears: a line already said is never re-typed.
  const [animate] = useState(typing);
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!animate) return undefined;
    const words = text.split(' ');
    let i = 0;
    const id = window.setInterval(() => {
      i += 1;
      setN(words.slice(0, i).join(' ').length);
      if (i >= words.length) window.clearInterval(id);
    }, 90);
    return () => window.clearInterval(id);
  }, [text, animate]);
  return animate ? text.slice(0, n) : text;
}
