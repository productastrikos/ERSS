/**
 * The AI call-taker's calls and the AI's forecast, kept current while a panel shows them.
 *
 * Both are small, in-memory on the server, and change as the story moves — a call line lands
 * every few seconds, the forecast changes when an ambulance is named or a caller adds a fact —
 * so each is polled, and re-read at once when the incident's own feed says something moved.
 * Request-tagged state, set only inside the promise callbacks (the repo's pattern for effects
 * that fetch — see stores/decisions.ts).
 */

import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { onSocket } from '../socket';
import type { CallRecord, Forecast } from '../types';

interface Polled<T> { key: string; data: T | null; error: string | null }

function usePolled<T>(
  key: string | null,
  load: (key: string) => Promise<T>,
  everyMs: number,
  watch?: (key: string, bump: () => void) => Array<() => void>,
  done?: (data: T) => boolean,
): { data: T | null; error: string | null } {
  const [state, setState] = useState<Polled<T>>({ key: '', data: null, error: null });
  const [tick, setTick] = useState(0);
  const finished = useRef(false);

  useEffect(() => {
    if (!key) return undefined;
    let cancelled = false;
    load(key)
      .then((data) => {
        if (cancelled) return;
        finished.current = done?.(data) ?? false;
        setState({ key, data, error: null });
      })
      .catch((err: Error) => { if (!cancelled) setState((s) => ({ key, data: s.key === key ? s.data : null, error: err.message })); });
    return () => { cancelled = true; };
    // `load` and `done` are module-level or stable by construction.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, tick]);

  useEffect(() => {
    if (!key) return undefined;
    finished.current = false;
    const bump = () => setTick((n) => n + 1);
    const offs = watch?.(key, bump) ?? [];
    const every = setInterval(() => { if (!finished.current) bump(); }, everyMs);
    return () => { for (const off of offs) off(); clearInterval(every); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, everyMs]);

  const current = state.key === key ? state : { data: null, error: null };
  return { data: current.data, error: current.error };
}

const callsOf = (ref: string) => api.live.calls(ref).then((r) => r.calls);

/** Every 999 call the AI call-taker has taken on one incident, live while one is in progress. */
export const useIncidentCalls = (ref: string | null) => usePolled<CallRecord[]>(
  ref, callsOf, 1500,
  (r, bump) => [onSocket('incident:timeline', (p) => { if (p.ref === r) bump(); })],
);

/** One call by id — the way to follow a call that has no incident yet. Stops polling once it ends. */
export const useCall = (id: string | null) => usePolled<CallRecord>(
  id, api.live.call, 1000, undefined, (c) => c.status === 'ended' && c.incidentRef !== null,
);

/** The alerts the AI expects this incident to cause next. */
export const useForecast = (ref: string | null) => usePolled<Forecast>(
  ref, api.live.foresight, 4000,
  (r, bump) => [
    onSocket('assignment:update', (p) => { if (p.incidentRef === r) bump(); }),
    onSocket('incident:timeline', (p) => { if (p.ref === r) bump(); }),
  ],
);

/** Every call the AI call-taker has taken — the Call centre's call log, kept current. */
export function useAllCalls() {
  return usePolled<CallRecord[]>('all', () => api.live.allCalls().then((r) => r.calls), 4000,
    (_key, bump) => [onSocket('incident:new', bump), onSocket('alert:new', bump), onSocket('sim:reset', bump)]);
}
