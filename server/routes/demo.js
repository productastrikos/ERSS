/**
 * /api/demo — what the field app's sign-in needs to run a demonstration smoothly.
 *
 *   GET  /api/demo/crews          every trial ambulance, its crew account and where it is based
 *                                 (public: the sign-in screen lists them before anyone signs in;
 *                                 the same accounts are printed on that screen anyway)
 *   GET  /api/demo/areas          the demo areas an ambulance can be brought to
 *   POST /api/demo/my-unit/area   bring the signed-in crew's ambulance to a demo area
 */

import { Router } from 'express';
import { z } from 'zod';
import { wrap, validation, forbidden } from '../lib/errors.js';
import { requireAuth } from '../lib/auth.js';
import { audit } from '../lib/audit.js';
import { actorFrom, auditActor } from '../services/actor.js';
import { DEMO_AREAS, demoCrews, relocateUnit } from '../sim/live.js';
import { one } from '../lib/db.js';

const router = Router();

router.get('/demo/crews', wrap(async (_req, res) => {
  res.json({ crews: await demoCrews() });
}));

router.get('/demo/areas', (_req, res) => {
  res.json({ areas: Object.entries(DEMO_AREAS).map(([key, a]) => ({ key, label: a.label })) });
});

router.post('/demo/my-unit/area', requireAuth, wrap(async (req, res) => {
  const r = z.object({ area: z.enum(['home', ...Object.keys(DEMO_AREAS)]) }).safeParse(req.body);
  if (!r.success) throw validation(r.error.flatten().fieldErrors);
  if (req.user.role !== 'responder' && req.user.role !== 'admin') throw forbidden('Only a crew account brings its ambulance');
  const unit = req.user.unit_id ? await one('SELECT ref FROM units WHERE id = $1', [req.user.unit_id]) : null;
  if (!unit) throw forbidden('This account is not bound to an ambulance');
  const out = await relocateUnit(unit.ref, r.data.area);
  await audit({ action: 'demo.unit.relocate', entity: 'unit', entityId: unit.ref, actor: auditActor(actorFrom(req.user)), payload: { area: r.data.area, station: out.station.ref, moved: out.moved } });
  res.json(out);
}));

export default router;
