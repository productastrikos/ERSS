/**
 * UAE PASS — the national digital identity. The integration seam. docs/15.
 *
 * The standard web flow, as the UAE PASS guide sets it out: redirect to /authorize, receive a
 * code at our callback, exchange it at /token (HTTP Basic, the client id and secret), read
 * the person at /userinfo. Modes, set by UAEPASS_MODE:
 *
 *   demo        no connection to UAE PASS at all. The sign-in screen says so, and offers the
 *               trial's seeded identities (routes/uaepass.js). The default, because this build
 *               has no entity credentials yet and a demonstration cannot depend on a phone
 *               with a staging UAE PASS account on it.
 *   staging     the real flow against UAE PASS staging. With no credentials it uses the public
 *               sandbox client (`sandbox_stage`), which the guide provides for proofs of concept
 *               and limits to staging. Verified 2026-11-06: /authorize accepts it with a
 *               localhost callback, and /token validates the credentials and then the code.
 *   production  the real flow against UAE PASS production. Needs the entity's own client id
 *               and secret, issued during UAE PASS onboarding. Refuses to run without them.
 *   off         no UAE PASS option on the sign-in screen.
 *
 * Everything that can be pure is pure and takes its settings as an argument, so it can be
 * tested without a network (test/uaepass.test.js). It never logs a token, a code or a profile.
 */

import { env } from '../config/env.js';

const HOSTS = {
  staging: 'https://stg-id.uaepass.ae',
  production: 'https://id.uaepass.ae',
};

/** Where a person without an account is sent. The design system's words and link. */
export const SIGNUP_URL = 'https://uaepass.ae/signup';

/** The guide's published sandbox client: staging only, never production. */
const SANDBOX = Object.freeze({ clientId: 'sandbox_stage', clientSecret: 'sandbox_stage' });

const TIMEOUT_MS = 8000;

export function settings(cfg = env.uaepass) {
  const mode = ['demo', 'staging', 'production', 'off'].includes(cfg.mode) ? cfg.mode : 'demo';
  const live = mode === 'staging' || mode === 'production';
  const sandbox = mode === 'staging' && !cfg.clientId;
  const clientId = cfg.clientId || (sandbox ? SANDBOX.clientId : '');
  const clientSecret = cfg.clientSecret || (sandbox ? SANDBOX.clientSecret : '');
  return {
    mode,
    live,
    sandbox,
    base: (cfg.baseUrl || HOSTS[mode] || '').replace(/\/$/, ''),
    clientId,
    clientSecret,
    scope: cfg.scope,
    acr: cfg.acr,
    redirectUri: cfg.redirectUri,
    postLogoutUri: cfg.postLogoutUri,
    /** Enough to start a real sign-in. */
    ready: live && Boolean(clientId && clientSecret),
  };
}

/** The address the person's browser is sent to. */
export function authorizeUrl(s, { state, redirectUri, locale = 'en' }) {
  const url = new URL(`${s.base}/idshub/authorize`);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', s.clientId);
  url.searchParams.set('scope', s.scope);
  url.searchParams.set('state', state);
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('acr_values', s.acr);
  url.searchParams.set('ui_locales', locale === 'ar' ? 'ar' : 'en');
  return url.toString();
}

/**
 * Where to send the person to end their UAE PASS session too. The guide requires this of a
 * service provider when the user logs out of its portal.
 */
export function logoutUrl(s, redirectUri) {
  const url = new URL(`${s.base}/idshub/logout`);
  url.searchParams.set('redirect_uri', redirectUri);
  return url.toString();
}

/** The fields this service uses, whatever else the profile carries. */
export function normaliseProfile(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const uuid = typeof raw.uuid === 'string' && raw.uuid ? raw.uuid : null;
  if (!uuid) return null;
  const idn = typeof raw.idn === 'string' ? raw.idn.replace(/\D/g, '') : '';
  const first = raw.firstnameEN ?? '';
  const last = raw.lastnameEN ?? '';
  return {
    uuid,
    /** The Emirates ID number, when the person has one. Absent for a visitor profile. */
    idn: idn || null,
    userType: typeof raw.userType === 'string' ? raw.userType.toUpperCase() : null,
    name: (raw.fullnameEN || `${first} ${last}`).trim() || null,
    mobile: typeof raw.mobile === 'string' ? raw.mobile : null,
  };
}

/** SOP1 has verified contact details but no verified identity. */
export const isVerifiedAccount = (profile) => profile?.userType === 'SOP2' || profile?.userType === 'SOP3';

/** An error from UAE PASS, with no token, code or profile in it. */
export class UaePassError extends Error {
  constructor(code, status = null) {
    super(`UAE PASS: ${code}`);
    this.code = code;
    this.status = status;
  }
}

async function call(url, init, fetchImpl) {
  let res;
  try {
    res = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    throw new UaePassError('unreachable');
  }
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new UaePassError(typeof body?.error === 'string' ? body.error : 'rejected', res.status);
  return body;
}

/** Swap the one-time code for an access token. The code is short-lived: use it at once. */
export async function exchangeCode(s, { code, redirectUri }, fetchImpl = fetch) {
  const basic = Buffer.from(`${s.clientId}:${s.clientSecret}`).toString('base64');
  const body = await call(`${s.base}/idshub/token`, {
    method: 'POST',
    headers: { Authorization: `Basic ${basic}`, 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({ grant_type: 'authorization_code', redirect_uri: redirectUri, code }).toString(),
  }, fetchImpl);
  if (typeof body?.access_token !== 'string') throw new UaePassError('no_token');
  return body.access_token;
}

/** Who that token belongs to. */
export async function fetchProfile(s, accessToken, fetchImpl = fetch) {
  const body = await call(`${s.base}/idshub/userinfo`, {
    method: 'GET',
    headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
  }, fetchImpl);
  const profile = normaliseProfile(body);
  if (!profile) throw new UaePassError('no_identity');
  return profile;
}
