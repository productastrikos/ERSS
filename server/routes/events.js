/**
 * /api/events — the Events subsystem: planned mass gatherings and the AI's medical-cover
 * plan for each (services/events.js, engines/eventPlan.js).
 */

import { Router } from 'express';
import { wrap, notFound } from '../lib/errors.js';
import { requireAnyCap } from '../lib/auth.js';
import { actorFrom } from '../services/actor.js';
import * as events from '../services/events.js';

const router = Router();
const VIEW = requireAnyCap('operations.view', 'analytics.view', 'executive.view', 'advisories.view');
const PLAN = requireAnyCap('operations.view', 'advisories.view');

router.get('/events', VIEW, wrap(async (_req, res) => {
  res.json(events.listEvents());
}));

router.get('/events/:ref/plan', VIEW, wrap(async (req, res) => {
  const plan = await events.planFor(req.params.ref);
  if (!plan) throw notFound('Event');
  res.json(plan);
}));

router.post('/events/:ref/approve', PLAN, wrap(async (req, res) => {
  const out = events.approve(req.params.ref, actorFrom(req.user));
  if (!out) throw notFound('Event');
  res.json(out);
}));

export default router;
