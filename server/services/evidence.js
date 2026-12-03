/**
 * Evidence an edge device uploads — the clip of the event and its snapshots.
 *
 * Files, not database rows: a clip is up to 25 MB and is only ever streamed back. They live
 * in EVIDENCE_DIR (config/env.js), which in production sits OUTSIDE the release folder so a
 * redeploy does not carry the evidence off with the old code; in development it defaults to
 * var/evidence at the repository root (git-ignored).
 *
 * A <video> or <img> cannot send the console's Bearer token, so the console is handed
 * SIGNED links instead: /api/evidence/<kind>/<file>?exp=…&sig=… — an HMAC of the path and
 * expiry under the session secret. The link is the permission; it expires
 * (EVIDENCE_LINK_HOURS), and a file name is never taken from the request unchecked.
 */

import { createHmac, timingSafeEqual } from 'node:crypto';
import { mkdir, writeFile, stat } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { env } from '../config/env.js';

const ROOT = env.edge.evidenceDir
  ? resolve(env.edge.evidenceDir)
  : join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'var', 'evidence');

export const KINDS = Object.freeze({
  clips: { ext: '.mp4', mime: 'video/mp4' },
  snapshots: { ext: '.jpg', mime: 'image/jpeg' },
});

/** An eventId is the device's (contract §3: ^[A-Za-z0-9._:-]{8,64}$); ':' is not a safe file character. */
const FILE_RE = /^[A-Za-z0-9._-]{8,96}$/;
export const fileNameFor = (eventId, suffix = '') => `${eventId.replace(/:/g, '_')}${suffix}`;

export const evidenceRoot = () => ROOT;

/** Where a stored file is, or null for a name that is not one of ours. */
export function pathOf(kind, file) {
  const k = KINDS[kind];
  if (!k || !FILE_RE.test(file) || !file.endsWith(k.ext)) return null;
  return join(ROOT, kind, file);
}

export async function save(kind, base, buffer) {
  const k = KINDS[kind];
  const file = `${base}${k.ext}`;
  const path = pathOf(kind, file);
  if (!path) throw new Error(`bad evidence name ${file}`);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, buffer);
  return { file, path, bytes: buffer.length };
}

export async function exists(kind, file) {
  const path = pathOf(kind, file);
  if (!path) return false;
  try { return (await stat(path)).isFile(); } catch { return false; }
}

const sign = (kind, file, exp) => createHmac('sha256', env.auth.sessionSecret)
  .update(`evidence:${kind}/${file}:${exp}`).digest('base64url');

/** A link the console can put straight into <video src> / <img src>. Relative to the API. */
export function signedUrl(kind, file, hours = env.edge.evidenceLinkHours) {
  const exp = Math.floor(Date.now() / 1000) + Math.round(hours * 3600);
  return `/api/evidence/${kind}/${encodeURIComponent(file)}?exp=${exp}&sig=${sign(kind, file, exp)}`;
}

export function verify(kind, file, exp, sig) {
  const e = Number(exp);
  if (!Number.isInteger(e) || e < Date.now() / 1000 || typeof sig !== 'string') return false;
  const want = Buffer.from(sign(kind, file, e));
  const got = Buffer.from(sig);
  return want.length === got.length && timingSafeEqual(want, got);
}
