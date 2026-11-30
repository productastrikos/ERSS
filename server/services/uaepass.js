/**
 * UAE PASS sign-in: from a verified person to an ERSS session. docs/15.
 *
 * UAE PASS answers WHO someone is. It never answers what they may do here: a dispatcher's
 * role and a paramedic's ambulance are ERSS's records, so a stranger with a perfectly good
 * UAE PASS account is not thereby a dispatcher. The rules, from the guide's linking section:
 *
 *   1  Match on the UAE PASS UUID, then on the Emirates ID. Never on email or mobile: a person
 *      can change those on UAE PASS at any time, which would orphan or misdirect the link.
 *   2  A staff account has to exist already. An unknown person is not given one.
 *   3  A member of the public may be onboarded on first sign-in, with a verified account (SOP2
 *      or SOP3). The design system forbids a separate registration form for this reason.
 *   4  Other attributes are refreshed at every sign-in, since they can change.
 */

import { randomBytes } from 'node:crypto';
import { one, query } from '../lib/db.js';
import { hashEmiratesId, hashPassword } from '../lib/auth.js';
import { logger } from '../lib/logger.js';
import { isVerifiedAccount } from '../integrations/uaepass.js';

export class LinkError extends Error {
  constructor(code) { super(code); this.code = code; }
}

/** The fixtures' identities are recognisable: nobody's real UUID starts like this. */
export const DEMO_UUID_PREFIX = 'erss-demo-';

async function findLinked(profile) {
  const byUuid = await one('SELECT id, role FROM users WHERE uaepass_uuid = $1 AND archived_at IS NULL', [profile.uuid]);
  if (byUuid) return byUuid;
  if (!profile.idn) return null;
  const { hash } = hashEmiratesId(profile.idn);
  return one('SELECT id, role FROM users WHERE eid_hash = $1 AND archived_at IS NULL', [hash]);
}

/**
 * The ERSS account behind a verified UAE PASS person, linking or onboarding as the rules allow.
 *
 * @param {{ uuid: string, idn: string|null, userType: string|null, name: string|null, mobile: string|null }} profile
 * @returns {Promise<string>} the user's id
 * @throws {LinkError} `unverified_account`
 */
export async function resolveUser(profile) {
  const found = await findLinked(profile);
  const eid = profile.idn ? hashEmiratesId(profile.idn) : null;

  if (found) {
    await query(
      `UPDATE users SET uaepass_uuid = $2,
              eid_hash = COALESCE(eid_hash, $3), eid_last3 = COALESCE(eid_last3, $4),
              uaepass_linked_at = COALESCE(uaepass_linked_at, now())
        WHERE id = $1`,
      [found.id, profile.uuid, eid?.hash ?? null, eid?.last3 ?? null],
    );
    // Citizens' names and numbers follow UAE PASS. Staff records are the employer's.
    if (found.role === 'citizen') {
      await query('UPDATE users SET name = COALESCE($2, name), phone = COALESCE($3, phone) WHERE id = $1', [found.id, profile.name, profile.mobile]);
    }
    return found.id;
  }

  // Nobody on file. Without a verified identity there is nothing to onboard from. A person
  // who IS verified becomes a citizen account and nothing more: this path cannot make anyone
  // staff, so a member of staff with no link yet lands on the citizen app, not the console.
  if (!isVerifiedAccount(profile)) throw new LinkError('unverified_account');

  const unusable = await hashPassword(randomBytes(32).toString('base64url'));
  const ref = `CIT-${randomBytes(2).toString('hex').toUpperCase()}`;
  const row = await one(
    `INSERT INTO users (ref, name, phone, role, password_hash, uaepass_uuid, eid_hash, eid_last3, uaepass_linked_at)
     VALUES ($1, $2, $3, 'citizen', $4, $5, $6, $7, now()) RETURNING id`,
    [ref, profile.name ?? 'UAE PASS user', profile.mobile, unusable, profile.uuid, eid?.hash ?? null, eid?.last3 ?? null],
  );
  logger.info({ ref }, '[uaepass] citizen onboarded on first sign-in');
  return row.id;
}

// ── One-time tickets ─────────────────────────────────────────────────────────
//
// The callback lands in the browser as a redirect, and this app keeps its session per tab
// in sessionStorage (web lib/authToken.ts), so the session has to reach the page somehow.
// A session token in a URL would end up in history and access logs. A ticket is single-use,
// lives for a minute, and is worthless once redeemed.

const TICKET_TTL_MS = 60_000;
const tickets = new Map();

export function issueTicket(userId, method) {
  const now = Date.now();
  for (const [t, v] of tickets) if (v.expires < now) tickets.delete(t);
  const ticket = randomBytes(32).toString('base64url');
  tickets.set(ticket, { userId, method, expires: now + TICKET_TTL_MS });
  return ticket;
}

export function redeemTicket(ticket) {
  const v = tickets.get(ticket);
  if (!v) return null;
  tickets.delete(ticket);
  return v.expires >= Date.now() ? v : null;
}

// ── The trial's identities ───────────────────────────────────────────────────

/**
 * The seeded people a demonstration can sign in as. Masked as UAE PASS screens mask an ID,
 * and with nothing on them that could be confused with a real person's record.
 */
export async function demoIdentities() {
  const { rows } = await query(
    `SELECT u.ref, u.name, u.role, u.eid_last3, a.short_name AS agency, h.name AS hospital
       FROM users u
       LEFT JOIN agencies a ON a.id = u.agency_id
       LEFT JOIN hospitals h ON h.id = u.hospital_id
      WHERE u.uaepass_uuid LIKE $1 AND u.archived_at IS NULL
      ORDER BY u.ref`,
    [`${DEMO_UUID_PREFIX}%`],
  );
  return rows;
}
