/**
 * The AI call log — every 999 call the AI call-taker has taken, on the Call centre page.
 *
 * One row per call: when, who rang and from where, how the AI handled it (a second report
 * on an incident a camera already raised, or a new emergency the AI opened), the priority
 * it decided and how long that took. Click a row to read the whole call — the transcript,
 * why it was the same incident, the decision and the handling checklist (CallCard, the same
 * card the incident panel shows). Live while a call is in progress.
 */

import { useMemo, useState } from 'react';
import { Bot, Camera, ChevronDown, ChevronRight, Link2, Phone, PhoneCall, PlusCircle } from 'lucide-react';
import { api, ApiError } from '../../../lib/api';
import { useAllCalls } from '../../../lib/stores/calls';
import { useCan } from '../../../lib/stores/session';
import { toast } from '../../../lib/stores/toast';
import type { CallRecord } from '../../../lib/types';
import { Card, Chip, EmptyState } from '../../../shared/ui';
import { CallCard } from '../../detail/CallLog';

const GST = 'Asia/Dubai';
const when = (iso: string) => new Intl.DateTimeFormat('en-GB', { timeZone: GST, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(new Date(iso));
const mmss = (s: number | null | undefined) => (s == null ? '—' : `${Math.floor(s / 60)}:${String(Math.round(s) % 60).padStart(2, '0')}`);
const median = (xs: number[]) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };

export function CallLogCard() {
  const { data } = useAllCalls();
  const calls = useMemo(() => data ?? [], [data]);
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const canRun = useCan('scenario.control');

  const totals = useMemo(() => ({
    all: calls.length,
    live: calls.filter((c) => c.status === 'live').length,
    linked: calls.filter((c) => c.mode === 'linked').length,
    opened: calls.filter((c) => c.mode === 'new').length,
    toPriority: median(calls.filter((c) => c.mode === 'new' && c.triage?.handlingSec != null).map((c) => c.triage!.handlingSec as number)),
  }), [calls]);

  const simulate = async () => {
    setBusy(true);
    try {
      await api.sim.next('DEMO-5', true);
      toast({ level: 'success', title: 'A 999 call is coming in', body: 'The AI call-taker answers in a few seconds — it appears at the top of this log.' });
    } catch (e) {
      toast({ level: 'danger', title: 'Could not put the call through', body: e instanceof ApiError && e.status === 409 ? 'A demo is still running — use Restart PoC, then try again.' : (e as Error).message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card title="AI call-taker · call log" subtitle="Every 999 call the AI answered — how it handled each one. Click a call to read it."
          actions={canRun ? (
            <button type="button" className="u-btn u-btn--secondary u-btn--sm" disabled={busy} onClick={() => void simulate()}>
              <PhoneCall aria-hidden /> Simulate a 999 call
            </button>
          ) : undefined} flush>
      <div className="calllog">
        <div className="calllog__kpis">
          <div><span>Calls answered by AI</span><strong>{totals.all}</strong>{totals.live > 0 && <em>{totals.live} live now</em>}</div>
          <div><span>Same incident · second report</span><strong>{totals.linked}</strong><small>no duplicate incident, no second ambulance</small></div>
          <div><span>New emergencies opened by AI</span><strong>{totals.opened}</strong><small>priority decided from the call</small></div>
          <div><span>Median time to priority</span><strong>{mmss(totals.toPriority)}</strong><small>from answer to incident opened</small></div>
        </div>

        {calls.length === 0 ? (
          <EmptyState icon={<Phone aria-hidden />} title="No AI-handled calls yet"
                      body="Run a demo from “Run demo” in the top bar — the CCTV collision brings a witness call, the 999-call demo is the AI taking a new emergency." />
        ) : (
          <table className="pillar__table calllog__table">
            <thead>
              <tr><th aria-label="Open" /><th>Time (GST)</th><th>Call</th><th>Caller</th><th>How the AI handled it</th><th>Priority</th><th className="numeric">Duration</th><th>Status</th></tr>
            </thead>
            <tbody>
              {calls.map((c) => <Row key={c.id} call={c} open={open === c.id} onToggle={() => setOpen((o) => (o === c.id ? null : c.id))} />)}
            </tbody>
          </table>
        )}
      </div>
    </Card>
  );
}

function Row({ call: c, open, onToggle }: { call: CallRecord; open: boolean; onToggle: () => void }) {
  const live = c.status === 'live';
  const handled = c.mode === 'linked'
    ? <><Link2 aria-hidden /> Same incident as camera · <b>{c.incidentRef}</b></>
    : c.mode === 'new'
      ? <><PlusCircle aria-hidden /> New emergency · AI opened <b>{c.incidentRef ?? '…'}</b></>
      : <><Bot aria-hidden /> AI is asking the questions…</>;
  return (
    <>
      <tr className={`calllog__row${open ? ' is-open' : ''}${live ? ' is-live' : ''}`} onClick={onToggle}>
        <td>{open ? <ChevronDown aria-hidden /> : <ChevronRight aria-hidden />}</td>
        <td className="mono">{when(c.startedAt)}</td>
        <td className="mono">{c.id}</td>
        <td>{c.caller.number}<small>{c.caller.location.name ?? 'Handset location'}</small></td>
        <td className="calllog__how">{handled}{c.mode === 'linked' && <small><Camera aria-hidden /> {c.link ? `${Math.round(c.link.distanceM)} m, ${Math.round(c.link.apartSec)} s apart` : ''}</small>}</td>
        <td>{c.triage ? <span className="calllog__prio" data-p={c.triage.priority}>{c.triage.priority}</span> : '—'}{c.triage && <small>{c.triage.kindLabel}</small>}</td>
        {/* eslint-disable-next-line react-hooks/purity -- elapsed time of a live call, re-read on every poll */}
        <td className="numeric mono">{mmss(c.durationSec ?? (live ? (Date.now() - Date.parse(c.startedAt)) / 1000 : null))}</td>
        <td>{live ? <Chip tone="danger">Live</Chip> : <Chip tone="neutral">Ended</Chip>}</td>
      </tr>
      {open && (
        <tr className="calllog__detail"><td colSpan={8}><div><CallCard call={c} /></div></td></tr>
      )}
    </>
  );
}
