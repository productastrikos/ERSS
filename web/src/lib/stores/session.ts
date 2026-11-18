/**
 * Session and bootstrap state.
 *
 * `bootstrap()` is ONE request that returns everything a surface needs on load —
 * user, jurisdiction pack, agencies, feeds, scenarios, clock, integration status.
 * A cold load is one round trip, not eleven.
 */

import { createStore, useStore } from './createStore';
import { anchorClock } from './now';
import { api, ApiError } from '../api';
import { setToken } from '../authToken';
import type { Bootstrap, SessionUser, ClockSnapshot, PocScope } from '../types';

/** The tab title names who is signed in here — with three tabs open, that is the
 *  difference between testing the right screen and the wrong one. */
function titleFor(user: SessionUser | null): void {
  document.title = user ? `${user.name} · ${user.roleLabel} — ERSS Dubai` : 'ERSS Dubai';
}

interface SessionState {
  status: 'idle' | 'loading' | 'ready' | 'error';
  user: SessionUser | null;
  boot: Bootstrap | null;
  clock: ClockSnapshot | null;
  error: string | null;
  /** True when the backend is reachable but its database is not — a distinct state
   *  from "offline", and one the UI must say out loud rather than showing zeros. */
  dbDown: boolean;
  /** Why a UAE PASS sign-in did not complete, for the login screen to say. */
  uaepassError: string | null;
}

export const sessionStore = createStore<SessionState>({
  status: 'idle',
  user: null,
  boot: null,
  clock: null,
  error: null,
  dbDown: false,
  uaepassError: null,
});

/**
 * The browser just came back from UAE PASS: exchange the one-time ticket for this tab's
 * session, and take it out of the address bar. Once per page load, and every bootstrap waits
 * for it, so nothing reads "signed out" a moment before the session arrives.
 */
const uaepassReturn: Promise<void> = (async () => {
  if (typeof window === 'undefined') return;
  const params = new URLSearchParams(window.location.search);
  const ticket = params.get('uaepass');
  const failed = params.get('uaepass_error');
  if (!ticket && !failed) return;
  params.delete('uaepass');
  params.delete('uaepass_error');
  const rest = params.toString();
  window.history.replaceState(null, '', `${window.location.pathname}${rest ? `?${rest}` : ''}`);
  if (failed) { sessionStore.set({ uaepassError: failed }); return; }
  try {
    const { token } = await api.auth.uaepass.redeem(ticket as string);
    setToken(token);
  } catch {
    sessionStore.set({ uaepassError: 'expired' });
  }
})();

export async function loadBootstrap(): Promise<void> {
  sessionStore.set({ status: 'loading', error: null });
  await uaepassReturn;
  try {
    const boot = await api.bootstrap();
    // Counters and countdowns run on the server's clock, not this device's.
    anchorClock({ now: boot.serverTime, speed: boot.clock.speed, state: boot.clock.state });
    // A token the server no longer honours (expired, revoked, a reseeded database) is
    // dropped, so the tab shows the login screen instead of failing request by request.
    if (!boot.user) setToken(null);
    titleFor(boot.user);
    sessionStore.set({
      status: 'ready',
      user: boot.user,
      boot,
      clock: boot.clock,
      error: null,
      dbDown: false,
    });
  } catch (err) {
    const e = err as ApiError;
    // The backend address is derived from configuration, never written here — so the
    // message stays true if the port or host changes.
    const backend = import.meta.env.VITE_API_URL || `${window.location.origin} (dev proxy)`;
    sessionStore.set({
      status: 'error',
      error: e.isOffline
        ? `Cannot reach the ERSS backend at ${backend}. Is it running?`
        : e.isDbDown
          ? `Database unavailable${e.hint ? ` — ${e.hint}` : ''}`
          : e.message,
      dbDown: e.isDbDown,
    });
  }
}

export async function signIn(identifier: string, password: string): Promise<SessionUser> {
  const { user, token } = await api.auth.login(identifier, password);
  setToken(token);
  sessionStore.set({ user });
  // Re-bootstrap: permissions, zone scope and the nav all depend on who is asking.
  await loadBootstrap();
  return user;
}

/** The trial's simulated UAE PASS sign-in: no UAE PASS involved (server routes/uaepass.js). */
export async function signInUaePassDemo(ref: string): Promise<SessionUser> {
  const { user, token } = await api.auth.uaepass.demo(ref);
  setToken(token);
  sessionStore.set({ user, uaepassError: null });
  await loadBootstrap();
  return user;
}

export async function signOut(): Promise<void> {
  let ssoLogoutUrl: string | null | undefined = null;
  try { ({ ssoLogoutUrl } = await api.auth.logout()); } catch { /* clearing local state matters more */ }
  setToken(null);
  sessionStore.set({ user: null });
  // Signed in through UAE PASS: its session ends too, as its guide requires. It comes back here.
  if (ssoLogoutUrl) { window.location.assign(ssoLogoutUrl); return; }
  await loadBootstrap();
}

export function setClock(clock: ClockSnapshot): void {
  anchorClock(clock);
  sessionStore.set({ clock });
}

// ── Hooks ────────────────────────────────────────────────────────────────────

export const useSession = () => useStore(sessionStore);
export const useUser = () => useStore(sessionStore, (s) => s.user);
export const useClock = () => useStore(sessionStore, (s) => s.clock);
export const useBoot = () => useStore(sessionStore, (s) => s.boot);

/** The trial's scope. Before bootstrap lands it reads as the trial — never flash the
 *  emirate-wide controls on a build that is not going to show them. */
const POC_DEFAULT: PocScope = { enabled: true, fleetSize: 8, camerasPerUnit: 2, roadOnly: true, calls: false };
export const usePoc = (): PocScope => useStore(sessionStore, (s) => s.boot?.poc ?? POC_DEFAULT);

/** Capability check. The nav is generated from these, so a role without a capability
 *  sees no item rather than a disabled one. */
export function useCan(capability: string): boolean {
  const user = useUser();
  return user?.capabilities.includes(capability) ?? false;
}

export function can(capability: string): boolean {
  return sessionStore.get().user?.capabilities.includes(capability) ?? false;
}
