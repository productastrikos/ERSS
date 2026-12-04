/**
 * Edge analytics devices — who they are and what they are seeing right now.
 *
 * A device is a camera with its own AI (at GITEX, the booth laptop: data/reference/gitex.js).
 * It authenticates with its own API key (EDGE_DEVICES, config/env.js), may only report for
 * the cameras bound to it in cameras.js (`edge.deviceId`), and sends a heartbeat about once
 * a second with its live counters and a small preview frame (routes/ingest.js).
 *
 * This module holds that live state in memory — like an alert, it is a signal, not a record —
 * and fans it out as `edge:status`. A device that stops sending is marked offline.
 */

import { createHash, timingSafeEqual } from 'node:crypto';
import { env } from '../config/env.js';
import { nowIso } from '../lib/clock.js';
import { logger } from '../lib/logger.js';
import * as fanout from '../realtime/fanout.js';
import { CAMERAS, cameraById } from '../data/reference/cameras.js';

/**
 * No heartbeat for this long and the device is shown offline. It sends one a second while
 * somebody is down and every five seconds otherwise, and a slow venue link can delay one or
 * two — 20 s says "offline" only when it is.
 */
const OFFLINE_MS = 20_000;
/** A preview frame larger than this is dropped (the heartbeat still counts). */
export const PREVIEW_MAX_BYTES = 80 * 1024;

const digest = (s) => createHash('sha256').update(String(s)).digest();
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

/**
 * The device a key belongs to, or null. Read from env on every call: validateEnv() fills in
 * the development device after this module has loaded (ES imports run first).
 */
export function deviceForKey(key) {
  if (!key || typeof key !== 'string') return null;
  const got = digest(key);
  let found = null;
  for (const d of env.edge.devices) {
    if (timingSafeEqual(digest(d.key), got)) found = d.id;
  }
  return found;
}

/** The cameras a device may report for. */
export const camerasOf = (deviceId) => CAMERAS.filter((c) => c.edge?.deviceId === deviceId);
export const cameraOfDevice = (deviceId, cameraId) => {
  const c = cameraById(cameraId);
  return c && c.edge?.deviceId === deviceId ? c : null;
};

const devices = new Map();

function stateOf(deviceId) {
  let d = devices.get(deviceId);
  if (!d) {
    d = {
      deviceId, online: false, firstSeenAt: null, lastSeenAt: null, uptimeSec: null,
      model: null, cameras: [], preview: null,
    };
    devices.set(deviceId, d);
  }
  return d;
}

/** What the console is told: never the key, and the preview as a data URL it can draw. */
function shape(d) {
  const registered = camerasOf(d.deviceId);
  return {
    deviceId: d.deviceId,
    online: d.online,
    lastSeenAt: d.lastSeenAt,
    uptimeSec: d.uptimeSec,
    model: d.model,
    /** The device's uplink and its send queue — what is still waiting to reach ERSS. */
    link: d.link ?? null,
    cameras: registered.map((c) => {
      const live = d.cameras.find((x) => x.cameraId === c.id) ?? null;
      return {
        cameraId: c.id,
        name: c.name,
        place: c.place ? { name: c.place.name, detail: c.place.detail, lng: c.place.lng, lat: c.place.lat } : { name: c.name, lng: c.lng, lat: c.lat },
        status: d.online ? (live?.status ?? 'no_signal') : 'offline',
        fps: live?.fps ?? null,
        frame: live?.frame ?? null,
        peopleInView: live?.peopleInView ?? null,
        peopleDown: live?.peopleDown ?? null,
        persons: live?.persons ?? [],
        activeEventId: live?.activeEventId ?? null,
        // v0.4: the thresholds and site set-up the device runs with, demo mode and face blur
        kinematics: live?.kinematics ?? null,
        demo: live?.demo ?? null,
        privacy: live?.privacy ?? null,
        calibration: live?.calibration ?? null,
      };
    }),
    preview: d.online ? d.preview : null,
  };
}

const publish = (d) => fanout.edgeStatus(shape(d));

/** Every device ERSS knows a key for, seen or not — the REST floor under `edge:status`. */
export function list() {
  return env.edge.devices.map((x) => shape(stateOf(x.id)));
}

export function heartbeat(deviceId, body) {
  const d = stateOf(deviceId);
  const at = nowIso();
  const cameIn = !d.online;
  d.online = true;
  d.firstSeenAt ??= at;
  d.lastSeenAt = at;
  d.uptimeSec = body.uptimeSec ?? null;
  d.model = body.model ?? d.model;
  d.link = body.link ?? null;
  d.cameras = (body.cameras ?? [])
    .filter((c) => cameraOfDevice(deviceId, c.cameraId))
    .map((c) => ({
      cameraId: c.cameraId,
      status: c.status ?? 'ok',
      fps: c.fps ?? null,
      frame: c.frame ?? null,
      peopleInView: c.peopleInView ?? null,
      peopleDown: c.peopleDown ?? null,
      persons: (c.persons ?? []).slice(0, 12),
      activeEventId: c.activeEventId ?? null,
      kinematics: c.kinematics ?? null,
      demo: c.demo ?? null,
      privacy: c.privacy ?? null,
      calibration: c.calibration ?? null,
    }));
  const p = body.preview;
  // Plain base64 only: it goes straight into an <img src="data:…"> on every console.
  if (p?.dataBase64 && BASE64.test(p.dataBase64) && cameraOfDevice(deviceId, p.cameraId)) {
    // base64 is 4/3 the bytes it encodes.
    const bytes = Math.floor((p.dataBase64.length * 3) / 4);
    d.preview = bytes <= PREVIEW_MAX_BYTES
      ? { cameraId: p.cameraId, capturedAt: p.capturedAt ?? at, dataUrl: `data:image/jpeg;base64,${p.dataBase64}` }
      : d.preview;
  }
  if (cameIn) logger.info({ deviceId }, '[edge] device online');
  publish(d);
}

/** The live preview of a camera, for a detection that has no clip yet. */
export const previewOf = (cameraId) => {
  for (const d of devices.values()) if (d.online && d.preview?.cameraId === cameraId) return d.preview;
  return null;
};

let sweep = null;
export function startEdgeWatch() {
  if (sweep) return;
  sweep = setInterval(() => {
    const now = Date.now();
    for (const d of devices.values()) {
      if (d.online && d.lastSeenAt && now - Date.parse(d.lastSeenAt) > OFFLINE_MS) {
        d.online = false;
        logger.warn({ deviceId: d.deviceId, lastSeenAt: d.lastSeenAt }, '[edge] device offline');
        publish(d);
      }
    }
  }, 2_000);
  sweep.unref?.();
}
