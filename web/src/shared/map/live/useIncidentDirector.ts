/**
 * The incident director — the live map following an emergency by itself.
 *
 * The user's brief, in their words: "if an incident happens, zoom to that area, show the
 * nearby ambulances by itself, show the AI choosing the best route, auto-send the job to
 * the best ambulance, then automatically follow the ambulance with live details." This
 * hook is that sequence, driven by the data rather than by timers, so it can never run
 * ahead of what has actually happened:
 *
 *   deciding     a camera raised it and nobody is assigned: fly to the scene, then frame
 *                it with the ambulances the AI is weighing once their routes are in
 *   dispatched   the job has been sent: frame the chosen crew and the scene together
 *   following    the crew is rolling: ride with it (the chase camera, followCamera.ts)
 *   arrived      on scene: let go and settle over the scene while the crew works
 *   transporting the patient is aboard and the crew leaves for hospital: ride with it
 *                again, all the way to the ambulance bay — and take the camera back to do
 *                it even if a person had it, because this is the second half of the story
 *   handover     at hospital: settle over the hospital, then pull back to the whole
 *                picture — ready for the next one
 *   cluster      several incidents are one event (server engines/cluster.js): no single crew
 *                to ride with, so the camera holds the whole scene and everyone converging
 *                on it, re-framing as they arrive, and the panel shows the event, not one
 *                of its parts
 *
 * …and two emergencies at once that are NOT one event (a mall in Mirdif, a flat in DSO): the
 * camera does not pick one and lose the other. While both are still waiting for, or driving
 * to, their crews, it holds both scenes and both crews in one frame (`concurrent`), and
 * goes back to the single story once only one is left on the road.
 *
 * Every step reads the live model (useLiveOps) and the AI's preview (decision:update);
 * the camera moves once per step, not on every poll. A person always wins: dragging the
 * map pauses the director for this story (lib/stores/director.ts), and the panel keeps
 * telling it.
 */

import { useEffect, useRef, useState, type RefObject } from 'react';
import type { Map as MapLibre } from 'maplibre-gl';
import { onSocket } from '../../../lib/socket';
import { openDetailAuto } from '../../../lib/stores/detail';
import { usePreview } from '../../../lib/stores/decisions';
import { useNow } from '../../../lib/stores/now';
import { useClusters, usePartnerVehicles } from '../../../lib/stores/partners';
import type { MajorIncident } from '../../../lib/types';
import { clearFollowRequest, directorStore, focusIncident, pauseDirector, resumeDirector, useDirector } from '../../../lib/stores/director';
import type { MapCanvasHandle } from '../MapCanvas';
import type { MapFocus } from '../useMapFocus';
import { prefersReducedMotion } from '../useMapFocus';
import { occlusion } from '../occlusion';
import type { LiveOpsModel } from './useLiveOps';

type LngLat = [number, number];

export type DirectorPhase = 'idle' | 'deciding' | 'dispatched' | 'following' | 'arrived' | 'transporting' | 'handover' | 'gone' | 'cluster';

/** How long an incident's own position stands in for the live feed picking it up. Past this, a
 *  story no feed mentions any more has finished; it is not still being decided. */
const AWAITING_FEED_MS = 60_000;

/** How long the room sees the arrival before the map pulls back to everything. */
const SETTLE_MS = 18_000;
/**
 * How long the map holds close on the scene when an alert lands, before it widens to show
 * the ambulances the AI is weighing. The AI's preview is ready within a second or two, and
 * framing the candidates straight away meant the zoom to the incident was never seen.
 */
const SCENE_DWELL_MS = 6_000;
const SCENE_ZOOM = 16;
/** A second detection within this of the first is framed together with it. */
const BOTH_WINDOW_MS = 90_000;
/** How wide the docked feed wall is (IncidentCctvPopup CctvFeedWall), to frame the map beside it. */
const FEED_WALL_PX = 270;

export interface DirectorOptions {
  live: LiveOpsModel;
  focus: MapFocus;
  mapRef: RefObject<MapCanvasHandle | null>;
  is3D: boolean;
  /** Ride with a response (assignment ref). */
  startChase: (asgRef: string) => void;
  /** Stop riding with anything. */
  releaseChase: () => void;
  /** Frame everything happening. */
  frameAll: () => void;
  chasing: string | null;
  /** How much of the map's left edge the docked feeds take (0 when they dock outside the map). */
  feedInset?: number;
}

export function useIncidentDirector(o: DirectorOptions): { phase: DirectorPhase; ref: string | null; paused: boolean; cluster: MajorIncident | null; concurrent: number } {
  const director = useDirector();
  const preview = usePreview(director.ref);
  const { live } = o;
  const clusters = useClusters();
  const vehicles = usePartnerVehicles();
  const now = useNow();
  // The event the incident being followed belongs to, if it is one.
  const cluster = director.ref ? clusters.find((c) => c.incidents.some((i) => i.ref === director.ref)) ?? null : null;

  // ── Pick up every new incident the moment it exists ────────────────────────
  // With its own position, so the map goes there now rather than on the next poll.
  useEffect(() => onSocket('incident:new', (inc) => {
    if (inc.isResting || inc.state === 'closed') return;
    focusIncident(inc.ref, inc.lng != null && inc.lat != null ? [inc.lng, inc.lat] : null);
    openDetailAuto({ kind: 'incident', ref: inc.ref });
  }), []);

  // The close-up on the scene is held for a beat before the AI's candidates are framed.
  const [settled, setSettled] = useState<string | null>(null);
  useEffect(() => {
    const ref = director.ref;
    if (!ref) return undefined;
    const id = window.setTimeout(() => setSettled(ref), SCENE_DWELL_MS);
    return () => window.clearTimeout(id);
  }, [director.ref]);

  // ── …and a story already in progress when the screen opens ─────────────────
  const pickedUp = useRef(false);
  useEffect(() => {
    if (pickedUp.current || directorStore.get().ref || !live.at) return;
    pickedUp.current = true;
    // The newest incident that nobody has reached yet: a call still waiting, else a crew
    // still driving to one.
    const waiting = [...live.alerts].sort((a, b) => b.reportedAt.localeCompare(a.reportedAt))[0];
    const driving = [...live.responses].filter((r) => !r.onsceneAt && r.leg === 'scene')
      .sort((a, b) => b.reportedAt.localeCompare(a.reportedAt))[0];
    // …else any response still running (on scene, to hospital, handing over): opened
    // mid-story, the screen should still tell the rest of it — and ride to hospital.
    const running = [...live.responses].sort((a, b) => b.reportedAt.localeCompare(a.reportedAt))[0];
    const ref = waiting?.ref ?? driving?.incidentRef ?? running?.incidentRef ?? null;
    if (!ref) return;
    focusIncident(ref);
    openDetailAuto({ kind: 'incident', ref });
  }, [live]);

  // ── Where the story is ─────────────────────────────────────────────────────
  const response = director.ref ? live.responses.find((r) => r.incidentRef === director.ref) ?? null : null;
  const alert = director.ref ? live.alerts.find((a) => a.ref === director.ref) ?? null : null;
  const phase: DirectorPhase = !director.ref ? 'idle'
    : cluster ? 'cluster'
    : !response ? (alert || (director.at && now - director.since < AWAITING_FEED_MS) ? 'deciding' : 'gone')
      : response.leg === 'hospital' || response.state === 'transporting' ? 'transporting'
        : response.state === 'at_hospital' ? 'handover'
          : response.onsceneAt || response.state === 'onscene' ? 'arrived'
            : response.state === 'enroute' ? 'following'
              : 'dispatched';

  // The crew leaving for hospital is the second half of the story: the map rides with it
  // again by itself, even if a person took the camera during the scene.
  const transportKey = phase === 'transporting' ? `${director.ref}|transport` : null;
  useEffect(() => {
    if (transportKey && directorStore.get().paused) resumeDirector();
  }, [transportKey]);

  const incidentAt: LngLat | null = response?.incident ?? alert?.position ?? director.at ?? null;
  const candidateAt = (preview?.candidates ?? []).slice(0, 3).map((c) => c.position).filter((p): p is LngLat => !!p);
  const weighing = preview?.status === 'ready' && candidateAt.length > 0 && settled === director.ref;

  // The latest of everything the camera effect needs, without making each a dependency —
  // the effect must fire once per STEP, not every time a vehicle moves a metre.
  const latest = useRef({ o, response, incidentAt, candidateAt });
  useEffect(() => { latest.current = { o, response, incidentAt, candidateAt }; });

  // ── …and a camera alert before the incident even exists ────────────────────
  // The five-stage detection raises its alert before it creates the incident; the room's
  // eyes go to the alert, so the map goes to where the camera is looking at the same moment.
  // A second camera raising something elsewhere while the first is still being handled frames
  // BOTH places: the room keeps the first story in view while the second one starts.
  const seenDetections = useRef(new Map<string, { at: LngLat; t: number }>());
  useEffect(() => onSocket('detection:stage', (d) => {
    if (!d?.id || !d.place || seenDetections.current.has(d.id)) return;
    const center: LngLat = [d.place.lng, d.place.lat];
    const others = [...seenDetections.current.values()].filter((x) => Date.now() - x.t < BOTH_WINDOW_MS).map((x) => x.at);
    seenDetections.current.set(d.id, { at: center, t: Date.now() });
    const { o: opts } = latest.current;
    const map = opts.mapRef.current?.map();
    if (!map) return;
    if (opts.chasing) opts.releaseChase();
    // Room down the left edge for the feeds, which dock there one above the other.
    if (others.length) { opts.focus.fitTo([...others, center], { padding: 80, left: opts.feedInset ?? FEED_WALL_PX, maxZoom: 15 }); return; }
    const padding = occlusion(map);
    if (prefersReducedMotion()) map.jumpTo({ center, zoom: SCENE_ZOOM, pitch: opts.is3D ? 52 : 0, padding });
    else map.flyTo({ center, zoom: SCENE_ZOOM, pitch: opts.is3D ? 52 : 0, padding, duration: 1800, essential: true });
  }), []);

  // A person dragging the map takes the camera for this story.
  useEffect(() => {
    let map: MapLibre | undefined;
    let tries = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const onDrag = (e: { originalEvent?: unknown }) => { if (e.originalEvent) pauseDirector(); };
    const attach = () => {
      map = o.mapRef.current?.map() ?? undefined;
      if (map) { map.on('dragstart', onDrag); return; }
      if (tries++ < 40) timer = setTimeout(attach, 250);
    };
    attach();
    return () => {
      if (timer) clearTimeout(timer);
      map?.off('dragstart', onDrag);
    };
  }, [o.mapRef]);

  // The panel shows the event as soon as there is one. It is the director's own panel, so a
  // person reading something else keeps it (lib/stores/detail.ts openDetailAuto).
  const clusterRef = cluster && !cluster.closedAt ? cluster.ref : null;
  const clusterSize = cluster?.incidentCount ?? 0;
  useEffect(() => {
    if (clusterRef) openDetailAuto({ kind: 'cluster', ref: clusterRef });
  }, [clusterRef, clusterSize]);

  // Everything converging on the scene: each incident, each crew still driving to one, each
  // partner vehicle. A crew that has left for hospital is no longer part of this picture.
  const scenePoints: LngLat[] = cluster && !cluster.closedAt ? [
    ...cluster.incidents.filter((i) => !i.closedAt).map((i) => i.position),
    ...live.responses.filter((r) => r.leg === 'scene' && r.unit && cluster.incidents.some((i) => i.ref === r.incidentRef)).map((r) => r.unit as LngLat),
    ...vehicles.filter((v) => v.state === 'enroute' && cluster.incidents.some((i) => i.ref === v.incidentRef)).map((v) => v.position),
  ] : [];
  const sceneRef = useRef(scenePoints);
  useEffect(() => { sceneRef.current = scenePoints; });

  // Two (or more) separate emergencies still waiting for, or driving to, a crew.
  const onTheRoad = live.responses.filter((r) => r.leg === 'scene' && !r.onsceneAt && r.state !== 'onscene');
  const storyRefs = new Set([...live.alerts.map((a) => a.ref), ...onTheRoad.map((r) => r.incidentRef)]);
  const concurrent = cluster ? 0 : storyRefs.size;
  const bothPoints: LngLat[] = concurrent >= 2 ? [
    ...live.alerts.map((a) => a.position),
    ...onTheRoad.flatMap((r) => (r.unit ? [r.incident, r.unit as LngLat] : [r.incident])),
  ] : [];
  // Room for the docked feeds only while one is still up (an incident nobody is driving to yet).
  const bothLeft = live.alerts.length ? (o.feedInset ?? FEED_WALL_PX) : 0;
  const bothRef = useRef({ points: bothPoints, left: bothLeft });
  useEffect(() => { bothRef.current = { points: bothPoints, left: bothLeft }; });
  const bothKey = concurrent >= 2 ? `both:${live.alerts.length}:${onTheRoad.length}` : '';
  // The camera moves when who is converging changes, not as each of them moves a metre.
  const sceneKey = cluster
    ? `${cluster.incidentCount}:${live.responses.filter((r) => r.leg === 'scene').length}:${vehicles.filter((v) => v.state === 'enroute').length}`
    : '';

  // ── The camera, once per step ──────────────────────────────────────────────
  const step = `${director.ref}|${phase}|${phase === 'deciding' ? (weighing ? 'weighing' : 'scene') : ''}|${sceneKey}|${bothKey}|${director.paused}`;
  useEffect(() => {
    if (!director.ref || director.paused) return undefined;
    const { o: opts, response: r, incidentAt: at, candidateAt: cands } = latest.current;
    const map = opts.mapRef.current?.map();
    const pitch = opts.is3D ? 52 : 0;
    const fly = (center: LngLat, zoom: number) => {
      if (!map) return;
      const padding = occlusion(map);   // centre it in what is visible, not under the drawer
      if (prefersReducedMotion()) map.jumpTo({ center, zoom, pitch, padding });
      else map.flyTo({ center, zoom, pitch, padding, duration: 1600, essential: true });
    };

    if (bothRef.current.points.length >= 2 && phase !== 'cluster') {
      if (opts.chasing) opts.releaseChase();
      opts.focus.fitTo(bothRef.current.points, { padding: 80, left: bothRef.current.left, maxZoom: 14.5 });
    } else if (phase === 'cluster') {
      if (opts.chasing) opts.releaseChase();
      if (sceneRef.current.length) opts.focus.fitTo(sceneRef.current, { padding: 130, maxZoom: 14.8 });
      else opts.frameAll();
    } else if (phase === 'deciding' && at) {
      if (opts.chasing) opts.releaseChase();
      if (weighing && cands.length) opts.focus.fitTo([at, ...cands], { padding: 120, maxZoom: 15.2 });
      else fly(at, SCENE_ZOOM);
    } else if (phase === 'dispatched' && r) {
      if (opts.chasing) opts.releaseChase();
      opts.focus.fitTo(r.unit ? [r.unit, r.incident] : [r.incident], { padding: 150, maxZoom: 15.6 });
    } else if (phase === 'following' && r) {
      opts.startChase(r.ref);
    } else if (phase === 'arrived' && r) {
      if (opts.chasing) opts.releaseChase();
      fly(r.incident, 16.2);
    } else if (phase === 'transporting' && r) {
      // Ride with the ambulance to the hospital. The routes feed can lag the state change
      // by a poll, so the chase is started on the response that is ON the hospital leg.
      opts.startChase(r.ref);
    } else if (phase === 'handover' && r) {
      if (opts.chasing) opts.releaseChase();
      fly(r.hospital?.position ?? r.unit ?? r.incident, 16.2);
      const back = setTimeout(() => latest.current.o.frameAll(), SETTLE_MS);
      return () => clearTimeout(back);
    }
    return undefined;
    // `step` is the whole dependency: it changes exactly when the story moves on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step]);

  // ── "Follow on map" from a panel ───────────────────────────────────────────
  useEffect(() => {
    const req = director.followRequest;
    if (!req) return;
    // The routes feed (useLiveOps, ~3 s poll) can lag a moment behind a fresh dispatch —
    // the panel's own decision trace often shows the new assignment before `live.responses`
    // has it. Clearing the request on the FIRST check, whether or not it matched, dropped
    // a click made in that window with no sign anything happened. Keep it live and re-check
    // on every routes update instead, for a few seconds, rather than a one-shot look.
    const match = live.responses.some((r) => r.ref === req.asgRef);
    if (match) {
      clearFollowRequest();
      o.startChase(req.asgRef);
    } else if (Date.now() - req.at > 6000) {
      clearFollowRequest();
    }
  }, [director.followRequest, live.responses, o]);

  return { phase, ref: director.ref, paused: director.paused, cluster, concurrent };
}
