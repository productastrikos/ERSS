/**
 * /api/calls/live — a live 998 call from the ERSS app on a real phone (services/liveCall.js).
 *
 *   POST /api/calls/live                 ring 998 from the handset's place     → 201 { call, greeting }
 *   POST /api/calls/live/:id/turn        what the caller said (final)          → 200 { reply, call, ended }
 *   POST /api/calls/live/:id/partial     what they are saying (interim)        → 204
 *   POST /api/calls/live/:id/listen      the caller's recorded voice (Whisper)  → 200 { heard, reply, call, ended }
 *   POST /api/calls/live/:id/speech      the AI's line as audio                  → 200 audio/wav | 204 (phone speaks)
 *   POST /api/calls/live/:id/end         hang up                                → 200 call
 *   GET  /api/calls/live/:id             the call as the console sees it        → 200 call
 *   GET  /api/calls/agent                the voice agent's status (no key shown)
 *
 * With a Groq key the phone sends its audio and ERSS hears it (services/callVoice.js);
 * without one the phone turns speech into text itself and only text travels. Audio is not
 * stored. The same capability as an SOS (citizen, admin): ringing 998 is an SOS, by voice.
 */

import { Router, raw } from 'express';
import { z } from 'zod';
import { wrap, validation } from '../lib/errors.js';
import { requireCap, requireAnyCap } from '../lib/auth.js';
import { audit } from '../lib/audit.js';
import { actorFrom, auditActor } from '../services/actor.js';
import * as live from '../services/liveCall.js';

const router = Router();
const CALL = requireCap('sos.create');

function parse(schema, data) {
  const r = schema.safeParse(data);
  if (!r.success) throw validation(r.error.flatten().fieldErrors);
  return r.data;
}

const ID = /^CALL-[A-Z0-9]{4,12}$/;
const idOf = (req) => {
  if (!ID.test(req.params.id)) throw validation({ id: ['Not a call id'] });
  return req.params.id;
};

router.post('/calls/live', CALL, wrap(async (req, res) => {
  const body = parse(z.object({
    lng: z.number().min(-180).max(180),
    lat: z.number().min(-90).max(90),
    accuracy: z.number().positive().optional(),
    placeName: z.string().trim().max(120).optional(),
    lang: z.enum(['en', 'ar', 'hi']).optional(),
  }), req.body);
  const out = await live.start({ user: req.user, ...body, accuracy: body.accuracy ?? null, placeName: body.placeName ?? null, lang: body.lang ?? 'en' });
  if (!out.resumed) {
    await audit({ action: 'call.live.start', entity: 'call', entityId: out.call.id, actor: auditActor(actorFrom(req.user)), payload: { mode: out.call.mode, incidentRef: out.call.incidentRef } });
  }
  res.status(out.resumed ? 200 : 201).json(out);
}));

router.post('/calls/live/:id/turn', CALL, wrap(async (req, res) => {
  const { text } = parse(z.object({ text: z.string().trim().min(1).max(600) }), req.body);
  res.json(await live.turn(idOf(req), req.user, text));
}));

router.post('/calls/live/:id/partial', CALL, wrap(async (req, res) => {
  const { text } = parse(z.object({ text: z.string().max(600) }), req.body);
  live.partial(idOf(req), req.user, text);
  res.status(204).end();
}));

// The caller's voice (one utterance, or the utterance so far with ?partial=1), recorded on
// the phone: Whisper hears it on the server. → { heard, reply, call, ended } | { heard } (partial)
router.post(
  '/calls/live/:id/listen',
  CALL,
  raw({ type: (r) => /^(audio|video)\//.test(r.headers['content-type'] ?? '') || r.headers['content-type'] === 'application/octet-stream', limit: '6mb' }),
  wrap(async (req, res) => {
    if (!Buffer.isBuffer(req.body)) throw validation({ body: ['Send the audio as the request body (audio/webm, audio/mp4, audio/wav)'] });
    const mime = String(req.get('content-type') ?? 'audio/webm').split(';')[0];
    res.json(await live.listen(idOf(req), req.user, req.body, mime, { partial: req.query.partial === '1' }));
  }),
);

// The AI's line in the server's voice (WAV), or 204: the phone speaks it itself.
router.post('/calls/live/:id/speech', CALL, wrap(async (req, res) => {
  const { text } = parse(z.object({ text: z.string().trim().min(1).max(600) }), req.body);
  const out = await live.speech(idOf(req), req.user, text);
  if (!out) { res.status(204).end(); return; }
  res.set('Content-Type', out.mime).set('Cache-Control', 'no-store').send(out.audio);
}));

router.post('/calls/live/:id/end', CALL, wrap(async (req, res) => {
  const call = await live.end(idOf(req), req.user);
  await audit({ action: 'call.live.end', entity: 'call', entityId: call.id, actor: auditActor(actorFrom(req.user)), payload: { durationSec: call.durationSec, incidentRef: call.incidentRef } });
  res.json(call);
}));

router.get('/calls/live/:id', CALL, wrap(async (req, res) => {
  res.json(live.get(idOf(req), req.user));
}));

router.get('/calls/agent', requireAnyCap('operations.view', 'sos.create'), (_req, res) => {
  res.json(live.status());
});

export default router;
