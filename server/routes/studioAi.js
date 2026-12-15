/**
 * /api/studio-ai — what Astrikos Studio computed, for the console (services/studioBridge.js).
 *
 * Read-only for every console role that sees analytics. The console never calls Studio: it
 * reads the results the bridge holds, so a Studio outage shows as stale results, not errors.
 */

import { Router } from 'express';
import { wrap, validation } from '../lib/errors.js';
import { requireAnyCap, requireCap } from '../lib/auth.js';
import { latest, history, status, pullNow, pullConfigured, RESULT_TYPES } from '../services/studioBridge.js';

const router = Router();
const VIEW = requireAnyCap('operations.view', 'executive.view', 'advisories.view', 'analytics.view');

/** Every latest result, grouped by type, with the bridge's state. */
router.get('/studio-ai', VIEW, wrap(async (_req, res) => {
  const rows = await latest();
  const byType = {};
  for (const r of rows) (byType[r.type] ??= []).push(r);
  res.json({ bridge: status(), results: byType });
}));

/** Earlier results for one key: ?type=&key=&limit= */
router.get('/studio-ai/history', VIEW, wrap(async (req, res) => {
  const { type, key } = req.query;
  if (!RESULT_TYPES.has(type) || typeof key !== 'string' || !key) throw validation({ type: 'a result type', key: 'required' });
  res.json(await history(type, key, Number(req.query.limit) || 48));
}));

/** Pull from Studio now rather than at the next interval. Scenario controllers only. */
router.post('/studio-ai/pull', requireCap('scenario.control'), wrap(async (_req, res) => {
  if (!pullConfigured()) return res.status(503).json({ error: { code: 'bridge_off', message: 'The Studio bridge is not configured on this server' } });
  res.json(await pullNow());
}));

export default router;
