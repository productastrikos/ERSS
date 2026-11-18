/**
 * /api/auth/uaepass — sign in with the national digital identity. docs/15.
 *
 *   GET  /config     what the sign-in screen should offer (public)
 *   GET  /start      begin the real flow: a redirect to UAE PASS
 *   GET  /callback   UAE PASS returns here with a code
 *   POST /redeem     the page swaps its one-time ticket for a session
 *   POST /demo       trial build only: sign in as a seeded identity, no UAE PASS involved
 *
 * The state parameter is the CSRF defence the guide recommends. It is random, and bound to
 * this browser by a signed, HTTP-only cookie that only these routes can read. The callback
 * refuses anything that does not match it, and never takes a destination from the request:
 * a person lands on the surface their ROLE belongs to, so this cannot be an open redirect.
 */

import { randomBytes, timingSafeEqual } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { env } from '../config/env.js';
import { poc } from '../config/poc.js';
import { one } from '../lib/db.js';
import { wrap, validation, notFound, conflict } from '../lib/errors.js';
import { audit } from '../lib/audit.js';
import { bus } from '../lib/bus.js';
import { logger } from '../lib/logger.js';
import {
  ROLES, cookieOptions, createSession, publicUser, resolveSession, signToken, verifyToken,
} from '../lib/auth.js';
import {
  SIGNUP_URL, UaePassError, authorizeUrl, exchangeCode, fetchProfile, settings,
} from '../integrations/uaepass.js';
import {
  DEMO_UUID_PREFIX, LinkError, demoIdentities, issueTicket, redeemTicket, resolveUser,
} from '../services/uaepass.js';

const router = Router();

const STATE_COOKIE = 'erss_uaepass_state';
const STATE_TTL_MS = 10 * 60_000;
const cookiePath = '/api/auth/uaepass';

const stateCookieOptions = () => ({
  httpOnly: true, sameSite: 'lax', secure: env.isProd, maxAge: STATE_TTL_MS, path: cookiePath,
});

const seal = (data) => signToken(Buffer.from(JSON.stringify(data)).toString('base64url'));
function unseal(sealed) {
  const raw = verifyToken(sealed);
  if (!raw) return null;
  try { return JSON.parse(Buffer.from(raw, 'base64url').toString()); } catch { return null; }
}

const sameString = (a, b) => {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
};

/** The surface a person belongs on. Relative, so it stays on whichever origin they used. */
const landing = (surface, params) => {
  const path = surface === 'mobile' ? '/app' : '/';
  return `${path}?${new URLSearchParams(params).toString()}`;
};

/**
 * The address UAE PASS must return the browser to. Configured in any real deployment. When it
 * is not, the page's own origin is used if it is one this server already trusts: behind a
 * proxy the Host header names the backend rather than the address the person is looking at.
 */
function callbackUriFor(req, s) {
  if (s.redirectUri) return s.redirectUri;
  const referer = req.get('referer');
  if (referer) {
    try {
      const { origin } = new URL(referer);
      if (env.corsOrigins.includes(origin)) return `${origin}${cookiePath}/callback`;
    } catch { /* an unparseable referer is simply not used */ }
  }
  return `${req.protocol}://${req.get('x-forwarded-host') ?? req.get('host')}${cookiePath}/callback`;
}

async function signedInUser(userId, req, method) {
  const { cookie, expiresAt } = await createSession(userId, { ua: req.get('user-agent'), ip: req.ip, method });
  const user = await resolveSession(cookie);
  await audit({
    action: 'auth.login', entity: 'user', entityId: user.id,
    actor: { id: user.id, ref: user.ref }, payload: { role: user.role, method },
  });
  // The same cue a password sign-in gives the live picture (sim/live.js).
  if (ROLES[user.role]?.surface === 'console') bus.publish('console:signin', { ref: user.ref });
  return { cookie, expiresAt, user };
}

// ── What the sign-in screen offers ───────────────────────────────────────────

router.get('/config', wrap(async (_req, res) => {
  const s = settings();
  const demo = s.mode === 'demo' && poc.enabled;
  res.json({
    mode: s.mode,
    /** False hides the button: UAE PASS is switched off, or production has no credentials. */
    available: demo || s.ready,
    live: s.ready,
    sandbox: s.sandbox,
    signupUrl: SIGNUP_URL,
    identities: demo
      ? (await demoIdentities()).map((u) => ({
        ref: u.ref,
        name: u.name,
        role: ROLES[u.role]?.label ?? u.role,
        surface: ROLES[u.role]?.surface ?? 'console',
        detail: u.hospital ?? u.agency ?? null,
        // UAE PASS screens mask the number the same way; only the last digits are on file.
        maskedId: `784-••••-•••••••-${u.eid_last3 ?? '•••'}`,
      }))
      : [],
  });
}));

// ── The real flow ────────────────────────────────────────────────────────────

router.get('/start', wrap(async (req, res) => {
  const s = settings();
  const surface = req.query.surface === 'mobile' ? 'mobile' : 'console';
  if (!s.ready) return res.redirect(landing(surface, { uaepass_error: 'not_configured' }));

  const state = randomBytes(24).toString('base64url');
  const redirectUri = callbackUriFor(req, s);
  res.cookie(STATE_COOKIE, seal({ state, surface, redirectUri, at: Date.now() }), stateCookieOptions());
  res.redirect(authorizeUrl(s, { state, redirectUri, locale: req.query.locale === 'ar' ? 'ar' : 'en' }));
}));

router.get('/callback', wrap(async (req, res) => {
  const s = settings();
  const held = unseal(req.cookies?.[STATE_COOKIE]);
  res.clearCookie(STATE_COOKIE, { ...stateCookieOptions(), maxAge: undefined });
  const surface = held?.surface ?? 'console';
  const fail = (code) => res.redirect(landing(surface, { uaepass_error: code }));

  if (!s.ready) return fail('not_configured');
  // Cancelled at UAE PASS, or refused there. Said plainly; never their words back into a URL.
  if (req.query.error) return fail(req.query.error === 'access_denied' ? 'cancelled' : 'rejected');

  const { code, state } = req.query;
  if (!held || typeof state !== 'string' || typeof code !== 'string' || !sameString(state, held.state)
      || Date.now() - held.at > STATE_TTL_MS) {
    await audit({ action: 'auth.uaepass_state_rejected', entity: 'user', entityId: 'uaepass', payload: {} });
    return fail('state');
  }

  try {
    const token = await exchangeCode(s, { code, redirectUri: held.redirectUri });
    const profile = await fetchProfile(s, token);
    const userId = await resolveUser(profile);
    const row = await one('SELECT role FROM users WHERE id = $1', [userId]);
    return res.redirect(landing(ROLES[row.role]?.surface ?? surface, { uaepass: issueTicket(userId, 'uaepass') }));
  } catch (err) {
    if (err instanceof LinkError) return fail(err.code);
    if (err instanceof UaePassError) {
      logger.warn({ code: err.code, status: err.status }, '[uaepass] sign-in failed');
      return fail(err.code === 'unreachable' ? 'unreachable' : 'rejected');
    }
    throw err;
  }
}));

router.post('/redeem', wrap(async (req, res) => {
  const parsed = z.object({ ticket: z.string().min(16).max(200) }).safeParse(req.body);
  if (!parsed.success) throw validation(parsed.error.flatten().fieldErrors);
  const held = redeemTicket(parsed.data.ticket);
  if (!held) throw conflict('That sign-in link has expired — please try again');
  const { cookie, expiresAt, user } = await signedInUser(held.userId, req, held.method);
  res.cookie(env.auth.cookieName, cookie, cookieOptions());
  res.json({ user: publicUser(user), expiresAt, token: cookie });
}));

// ── The trial build ──────────────────────────────────────────────────────────
//
// Demonstrating a government sign-in must not depend on a staging account on someone's phone.
// This touches no UAE PASS service and collects nothing: it only signs in the seeded people
// the login screen already lists, and the screen says it is a simulation.

router.post('/demo', wrap(async (req, res) => {
  const s = settings();
  if (s.mode !== 'demo' || !poc.enabled) throw notFound('Demo sign-in');
  const parsed = z.object({ ref: z.string().min(2).max(40) }).safeParse(req.body);
  if (!parsed.success) throw validation(parsed.error.flatten().fieldErrors);

  const row = await one(
    'SELECT id FROM users WHERE upper(ref) = upper($1) AND uaepass_uuid LIKE $2 AND archived_at IS NULL',
    [parsed.data.ref, `${DEMO_UUID_PREFIX}%`],
  );
  if (!row) throw notFound('Demo identity');
  const { cookie, expiresAt, user } = await signedInUser(row.id, req, 'uaepass_demo');
  res.cookie(env.auth.cookieName, cookie, cookieOptions());
  res.json({ user: publicUser(user), expiresAt, token: cookie });
}));

export default router;
