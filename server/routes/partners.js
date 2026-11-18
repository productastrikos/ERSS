/**
 * /api/partner, /api/hospital — the two partner apps, and the console's view of them.
 *
 * Authorisation is enforced here and in the queries, not in the client: a hospital account
 * reads only its own department's alerts, and an agency account only its own agency's.
 */

import { Router } from 'express';
import { z } from 'zod';
import { many, pool } from '../lib/db.js';
import { wrap, validation, forbidden, notFound, conflict } from '../lib/errors.js';
import { can, requireAnyCap, requireCap } from '../lib/auth.js';
import { audit } from '../lib/audit.js';
import { poc } from '../config/poc.js';
import { actorFrom, auditActor } from '../services/actor.js';
import * as partners from '../services/partners.js';
import * as prealert from '../services/prealert.js';
import * as clusters from '../services/clusters.js';
import { liveFor, remainingPathFor as pathFor } from '../sim/live.js';
import { frame as partnerFrame } from '../sim/partners.js';

const router = Router();

function parse(schema, data) {
  const r = schema.safeParse(data ?? {});
  if (!r.success) throw validation(r.error.flatten().fieldErrors);
  return r.data;
}

// ── The hospital app ─────────────────────────────────────────────────────────

const HOSPITAL = requireCap('partner.hospital');

function ownHospital(req) {
  if (!req.user.hospital_ref) throw forbidden('This account is not bound to a hospital');
  return req.user.hospital_ref;
}

router.get('/hospital/board', HOSPITAL, wrap(async (req, res) => {
  res.json(await partners.hospitalBoard(ownHospital(req), { liveFor, pathFor }));
}));

router.post('/hospital/alerts/:ref/ack', HOSPITAL, wrap(async (req, res) => {
  const { bay } = parse(z.object({ bay: z.string().min(1).max(60).optional() }), req.body);
  const alert = await partners.byRef(req.params.ref);
  if (!alert || alert.hospital?.ref !== ownHospital(req)) throw notFound('Alert');
  if (!alert.live) throw conflict('This alert has closed');
  res.json(await prealert.acknowledgeFromHospital(alert, { bay: bay ?? null, actor: actorFrom(req.user) }));
}));

router.post('/hospital/status', HOSPITAL, wrap(async (req, res) => {
  const body = parse(z.object({
    onDiversion: z.boolean().optional(),
    edOccupied: z.number().int().min(0).max(1000).optional(),
  }), req.body);
  await partners.setHospitalStatus(ownHospital(req), body, actorFrom(req.user));
  res.json(await partners.hospitalBoard(ownHospital(req), { liveFor, pathFor }));
}));

/**
 * Trial build only: which department this demonstration account answers for. The hospital the
 * AI picks depends on the incident, and a presenter needs to be looking at the right one.
 */
router.get('/hospital/options', HOSPITAL, wrap(async (_req, res) => {
  if (!poc.enabled) throw notFound('Hospital list');
  res.json(await many(`SELECT ref, name, area FROM hospitals ORDER BY name`));
}));

router.post('/hospital/bind', HOSPITAL, wrap(async (req, res) => {
  if (!poc.enabled) throw notFound('Hospital binding');
  const { hospitalRef } = parse(z.object({ hospitalRef: z.string().min(2).max(20) }), req.body);
  const { rowCount } = await pool.query(
    'UPDATE users SET hospital_id = (SELECT id FROM hospitals WHERE ref = $2) WHERE id = $1 AND EXISTS (SELECT 1 FROM hospitals WHERE ref = $2)',
    [req.user.id, hospitalRef],
  );
  if (!rowCount) throw notFound('Hospital');
  await audit({ action: 'hospital.bind', entity: 'user', entityId: req.user.ref, actor: auditActor(actorFrom(req.user)), payload: { hospitalRef } });
  res.json(await partners.hospitalBoard(hospitalRef, { liveFor, pathFor }));
}));

// ── The Civil Defence / Police app ───────────────────────────────────────────

const AGENCY = requireCap('partner.agency');

function ownParty(req) {
  const code = req.user.agency_code;
  if (!partners.AGENCY_PARTIES.includes(code)) throw forbidden('This account is not bound to a partner agency');
  return code;
}

router.get('/partner/board', AGENCY, wrap(async (req, res) => {
  res.json(await partners.agencyBoard(ownParty(req)));
}));

router.post('/partner/alerts/:ref/:step', AGENCY, wrap(async (req, res) => {
  const { step } = req.params;
  if (!partners.agencySteps.includes(step)) throw notFound('Step');
  ownParty(req);
  res.json(await partners.advanceAgency(req.params.ref, step, actorFrom(req.user)));
}));

// The console sees them all; an agency app only its own. Nobody else sees them at all.
router.get('/partner/vehicles', requireAnyCap('partner.view', 'partner.agency'), wrap(async (req, res) => {
  const vehicles = partnerFrame({ withPaths: true });
  res.json({ vehicles: can(req.user.role, 'partner.view') ? vehicles : vehicles.filter((v) => v.party === req.user.agency_code) });
}));

// ── The console's view ───────────────────────────────────────────────────────

const VIEW = requireCap('partner.view');

router.get('/partner/incident/:ref', VIEW, wrap(async (req, res) => {
  res.json(await partners.forIncident(req.params.ref));
}));

router.get('/live/clusters', VIEW, wrap(async (_req, res) => {
  res.json(await clusters.active({ liveFor }));
}));

router.get('/live/clusters/:ref', VIEW, wrap(async (req, res) => {
  res.json(await clusters.view(req.params.ref, { liveFor }));
}));

export default router;
