/**
 * /api/ingest — edge analytics devices pushing in (contract: integrations/edge-video-analytics,
 * v0.2), plus the two console-side reads that go with it:
 *
 *   POST /api/ingest/heartbeat                       device live state, ~1 Hz        → 204
 *   POST /api/ingest/detections                      phase fall | person_down        → 202 / 200
 *   PUT  /api/ingest/detections/:eventId/clip        the evidence clip (video/mp4)   → 201 / 200
 *   GET  /api/ingest/detections/:eventId             what ERSS did with it
 *   POST /api/ingest/detections/:eventId/events      got up, more people down, …     → 202
 *
 *   GET  /api/evidence/:kind/:file?exp&sig           a signed clip / snapshot link (no session)
 *   GET  /api/edge/devices                           the devices' live state (console)
 *
 * A device authenticates with `X-Api-Key` (EDGE_DEVICES), never a session, and may only
 * report for its own cameras. The device never sends the place, the kind or the priority.
 */

import { Router, raw } from 'express';
import { z } from 'zod';
import { wrap, validation, unauthorised, forbidden, notFound, AppError } from '../lib/errors.js';
import { requireCap } from '../lib/auth.js';
import * as edge from '../services/edge.js';
import * as ingest from '../services/ingest.js';
import * as evidence from '../services/evidence.js';

const router = Router();

function parse(schema, data) {
  const r = schema.safeParse(data);
  if (!r.success) throw validation(r.error.flatten().fieldErrors);
  return r.data;
}

/** The device behind the key, or 401. Read from the header only — never a query string. */
function device(req, _res, next) {
  const id = edge.deviceForKey(req.get('X-Api-Key'));
  if (!id) return next(unauthorised('Unknown or missing X-Api-Key'));
  req.edgeDevice = id;
  next();
}

const iso = z.string().datetime({ offset: true });
const EVENT_ID = /^[A-Za-z0-9._:-]{8,64}$/;
const bbox = z.array(z.number()).length(4);
const person = z.object({
  trackId: z.union([z.number(), z.string()]).optional(),
  state: z.string().max(40).optional(),
  down: z.boolean().optional(),
  stillSec: z.number().min(0).max(36000).optional(),
  bbox: bbox.optional(),
  fallAt: iso.optional(),
  torsoAngle: z.number().nullable().optional(),
}).passthrough();
// 0 × 0 before the camera's first frame (a device's very first heartbeat) is not an error.
const frame = z.object({ w: z.number().int().min(0), h: z.number().int().min(0) });
const jpeg = z.object({ mime: z.literal('image/jpeg'), capturedAt: iso.optional(), dataBase64: z.string().min(16) });

const heartbeatSchema = z.object({
  schemaVersion: z.string().optional(),
  deviceId: z.string().max(64).optional(),
  at: iso.optional(),
  uptimeSec: z.number().min(0).optional(),
  model: z.object({ name: z.string().max(80).optional(), version: z.string().max(40).optional(), runtime: z.string().max(40).optional() }).partial().optional(),
  cameras: z.array(z.object({
    cameraId: z.string().max(64),
    status: z.enum(['ok', 'no_signal', 'degraded']).optional(),
    fps: z.number().min(0).max(240).nullable().optional(),
    frame: frame.optional(),
    peopleInView: z.number().int().min(0).optional(),
    peopleDown: z.number().int().min(0).optional(),
    persons: z.array(person).max(32).optional(),
    activeEventId: z.string().regex(EVENT_ID).nullable().optional(),
  })).max(8).optional(),
  preview: jpeg.extend({ cameraId: z.string().max(64) }).optional(),
  /** The device's uplink as it measures it, and what is waiting to be sent (v0.3). */
  link: z.object({
    uplinkKBps: z.number().min(0).nullable().optional(),
    rttMs: z.number().min(0).nullable().optional(),
    queued: z.number().int().min(0).optional(),
    oldestQueuedSec: z.number().min(0).nullable().optional(),
    failed: z.number().int().min(0).optional(),
  }).optional(),
});

const detectionSchema = z.object({
  schemaVersion: z.string().optional(),
  eventId: z.string().regex(EVENT_ID),
  deviceId: z.string().max(64).optional(),
  cameraId: z.string().max(64),
  type: z.literal('person_down'),
  phase: z.enum(['fall', 'person_down']).default('person_down'),
  test: z.boolean().optional(),
  fallAt: iso,
  detectedAt: iso,
  stillSec: z.number().min(0).max(3600),
  confidence: z.number().min(0).max(1),
  rule: z.object({ stillThresholdSec: z.number().min(1).max(600) }).partial().optional(),
  people: z.object({
    inView: z.number().int().min(0).optional(),
    down: z.number().int().min(0).optional(),
    within2m: z.number().int().min(0).optional(),
  }).optional(),
  persons: z.array(person).max(32).optional(),
  posture: z.object({ before: z.string().max(40).optional(), after: z.string().max(40).optional(), descentMs: z.number().min(0).optional() }).optional(),
  frame: frame.optional(),
  location: z.object({
    lat: z.number().min(-90).max(90).optional(), lng: z.number().min(-180).max(180).optional(),
    venue: z.string().max(120).optional(), event: z.string().max(120).optional(),
    hall: z.string().max(60).optional(), booth: z.string().max(60).optional(),
  }).optional(),
  model: z.object({ name: z.string().max(80).optional(), version: z.string().max(40).optional() }).optional(),
  evidence: z.array(z.object({ label: z.string().max(60), value: z.string().max(200), anomalous: z.boolean().optional() })).max(12).optional(),
  snapshot: jpeg.optional(),
  clip: z.object({ willFollow: z.boolean().optional(), startAt: iso.optional(), endAt: iso.optional(), codec: z.literal('h264').optional() }).optional(),
  /** v0.3: how long this message waited on the device (its outbox) before this attempt. */
  delivery: z.object({ queuedSec: z.number().min(0).max(30 * 86400).optional(), attempt: z.number().int().min(1).optional() }).optional(),
});

const eventSchema = z.object({
  type: z.enum(['person_recovered', 'person_moved', 'people_down_changed', 'attended', 'withdrawn']),
  at: iso.optional(),
  peopleDown: z.number().int().min(0).max(50).optional(),
  note: z.string().max(200).optional(),
});

const eventIdParam = (req) => {
  const id = req.params.eventId;
  if (!EVENT_ID.test(id)) throw validation({ eventId: ['Not a valid eventId'] });
  return id;
};

// ── Device-side ──────────────────────────────────────────────────────────────

router.post('/ingest/heartbeat', device, wrap(async (req, res) => {
  const body = parse(heartbeatSchema, req.body);
  if (body.deviceId && body.deviceId !== req.edgeDevice) throw validation({ deviceId: ['Does not match the API key'] });
  edge.heartbeat(req.edgeDevice, body);
  res.status(204).end();
}));

router.post('/ingest/detections', device, wrap(async (req, res) => {
  const body = parse(detectionSchema, req.body);
  try {
    const out = await ingest.report(req.edgeDevice, body);
    res.status(out.status).json(out.body);
  } catch (err) {
    if (err.forbiddenCamera) throw forbidden(`Camera ${body.cameraId} is not registered to device ${req.edgeDevice}`);
    throw err;
  }
}));

router.put(
  '/ingest/detections/:eventId/clip',
  device,
  raw({ type: ['video/mp4', 'application/octet-stream'], limit: ingest.CLIP_MAX_BYTES }),
  wrap(async (req, res) => {
    const eventId = eventIdParam(req);
    if (!Buffer.isBuffer(req.body)) throw new AppError('unsupported_media_type', 415, 'Send the clip as Content-Type: video/mp4');
    const out = await ingest.clip(req.edgeDevice, eventId, req.body, {
      start: req.get('X-Clip-Start') ?? null,
      end: req.get('X-Clip-End') ?? null,
      sha256: req.get('X-Content-SHA256') ?? null,
      // v0.3: `quick` (small, sent first on a slow link) or `full` (the default)
      quality: req.get('X-Clip-Quality') === 'quick' ? 'quick' : 'full',
    });
    res.status(out.status).json(out.body);
  }),
);

router.get('/ingest/detections/:eventId', device, wrap(async (req, res) => {
  res.json(await ingest.status(req.edgeDevice, eventIdParam(req)));
}));

router.post('/ingest/detections/:eventId/events', device, wrap(async (req, res) => {
  const body = parse(eventSchema, req.body);
  res.status(202).json(await ingest.event(req.edgeDevice, eventIdParam(req), body));
}));

// ── Console-side ─────────────────────────────────────────────────────────────

/** A signed evidence link. The signature is the permission (services/evidence.js). */
router.get('/evidence/:kind/:file', wrap(async (req, res) => {
  const { kind, file } = req.params;
  const path = evidence.pathOf(kind, file);
  if (!path || !evidence.verify(kind, file, req.query.exp, req.query.sig)) throw notFound('Evidence');
  if (!(await evidence.exists(kind, file))) throw notFound('Evidence');
  res.set('Cache-Control', 'private, max-age=3600');
  // sendFile answers Range requests, which is what lets a <video> seek.
  res.type(evidence.KINDS[kind].mime).sendFile(path);
}));

router.get('/edge/devices', requireCap('operations.view'), wrap(async (_req, res) => {
  res.json(edge.list());
}));

export default router;
