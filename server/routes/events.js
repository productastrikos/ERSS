/**
 * /api/events — the Events subsystem: planned mass gatherings and the AI's medical-cover
 * plan for each (services/events.js, engines/eventPlan.js).
 */

import { Router } from 'express';
import { wrap, notFound } from '../lib/errors.js';
import { requireAnyCap } from '../lib/auth.js';
import { actorFrom } from '../services/actor.js';
import * as events from '../services/events.js';
import { serve } from '../services/studioInsights.js';

const router = Router();
const VIEW = requireAnyCap('operations.view', 'analytics.view', 'executive.view', 'advisories.view');
const PLAN = requireAnyCap('operations.view', 'advisories.view');

router.get('/events', VIEW, wrap(async (_req, res) => {
  res.json(events.listEvents());
}));

router.get('/events/:ref/plan', VIEW, wrap(async (req, res) => {
  const summary = events.summaryFor(req.params.ref);
  if (!summary) throw notFound('Event');
  // The plan is computed by Astrikos Studio's "ERSS · Events" flow; the summary (status,
  // approval) is ERSS's own live state.
  const plan = await serve('event-plan', { ref: req.params.ref }, {}, () => events.planCore(req.params.ref));
  if (!plan) throw notFound('Event');
  res.json({ ...plan, value: { ...plan.value, summary } });
}));

router.post('/events/:ref/approve', PLAN, wrap(async (req, res) => {
  const out = events.approve(req.params.ref, actorFrom(req.user));
  if (!out) throw notFound('Event');
  res.json(out);
}));

export default router;
