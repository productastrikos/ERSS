/**
 * The Events planner's map — one event, at one moment of the night (Events page).
 *
 * Drawn to be READ, not to show everything at once. By default only three things are on
 * the map: the viewing areas, filled by their predicted crowd level (no text — the colour
 * and the legend say it; hover for the figures); the AI's staging posts as numbered
 * markers matching the list beside the map; and the focus of the night. Everything else is
 * either contextual or opt-in:
 *
 *   · exits appear in the EGRESS phase only, and only the ones that run over capacity;
 *   · a post's reach, the station its crews come from and its hospital appear when that
 *     post is selected (or with "Post reach" on, every post's reach);
 *   · call hotspots, road closures and the stations/hospitals are layer toggles.
 *
 * A standalone layer, like radial search: the Events page mounts its own small map.
 */

import { ArcLayer, PathLayer, ScatterplotLayer, TextLayer } from '@deck.gl/layers';
import type { Layer } from '@deck.gl/core';
import type { EventExitLoad, EventMove, EventPhase, EventPlan, EventPost, EventSlot, FruinBand } from '../../../lib/types';
import { defineLayer } from '../layerRegistry';
import { rgba } from '../tokens';
import { discMarker, fontStack, label } from './kit';

export interface EventLayerToggles {
  crowd: boolean; posts: boolean; history: boolean; closures: boolean; reach: boolean; context: boolean;
}

export interface EventMapData {
  geometry: EventPlan['value']['geometry'] | null;
  slot: EventSlot | null;
  phase: EventPhase | null;
  moves: EventMove[];
  exits: EventExitLoad[];
  hotspots: EventPlan['value']['hotspots'];
  stations: EventPlan['value']['stations'];
  hospitals: EventPlan['value']['hospitals'];
  reachM: number;
  selectedPost: string | null;
  hovered: string | null;
  show: EventLayerToggles;
}

export const DEFAULT_TOGGLES: EventLayerToggles = { crowd: true, posts: true, history: false, closures: true, reach: false, context: false };

export const EMPTY_EVENT_MAP: EventMapData = {
  geometry: null, slot: null, phase: null, moves: [], exits: [], hotspots: [], stations: [], hospitals: [],
  reachM: 450, selectedPost: null, hovered: null, show: DEFAULT_TOGGLES,
};

/** The level-of-service ramp, as tokens — free flow green through crush-risk red. */
export const LOS_TOKEN: Record<FruinBand, string> = {
  A: '--app-success', B: '--app-success', C: '--app-info', D: '--app-warning', E: '--app-danger', F: '--app-danger',
};
/** E and F are both red; F is filled harder so "crush risk" reads as the worst. */
const LOS_ALPHA: Record<FruinBand, number> = { A: 0.16, B: 0.16, C: 0.2, D: 0.24, E: 0.28, F: 0.42 };

const OVER = { depthCompare: 'always', depthWriteEnabled: false } as const;
type LngLat = [number, number];
const at = (d: { lng: number; lat: number }): LngLat => [d.lng, d.lat];

export const eventPlanLayer = defineLayer<EventMapData>({
  id: 'event',
  group: 'operational',
  label: 'map.layer.event',
  order: 70,
  defaultVisible: true,
  source: { kind: 'feed' },

  deck: (d, ctx) => {
    const g = d.geometry;
    if (!g) return [];
    const theme = [ctx.theme];
    const out: Layer[] = [];
    const posts = d.show.posts ? (d.phase?.posts ?? []) : [];
    const sel = posts.find((p) => p.ref === d.selectedPost) ?? null;

    // ── Under everything: the streets that matter ────────────────────────────
    if (d.show.closures) {
      out.push(new PathLayer<{ path: LngLat[] }>({
        id: 'event:closures',
        data: g.closures,
        getPath: (c) => c.path,
        widthUnits: 'pixels', getWidth: 3, capRounded: true, jointRounded: true,
        getColor: rgba('--app-danger', 0.4),
        parameters: OVER, updateTriggers: { getColor: theme },
      }));
    }
    if (g.route) {
      out.push(new PathLayer<{ path: LngLat[] }>({
        id: 'event:route',
        data: [{ path: g.route }],
        getPath: (r) => r.path,
        widthUnits: 'pixels', getWidth: 4, capRounded: true, jointRounded: true,
        getColor: rgba('--app-accent', 0.7),
        parameters: OVER, updateTriggers: { getColor: theme },
      }));
    }

    if (d.show.history && d.hotspots.length) {
      const top = Math.max(...d.hotspots.map((h) => h.calls));
      out.push(new ScatterplotLayer<EventPlan['value']['hotspots'][number]>({
        id: 'event:hotspots',
        data: d.hotspots,
        getPosition: at,
        radiusUnits: 'meters',
        getRadius: (h) => 30 + 40 * (h.calls / top),
        getFillColor: (h) => rgba('--app-warning', 0.12 + 0.3 * (h.calls / top)),
        stroked: false,
        parameters: OVER, updateTriggers: { getFillColor: theme },
      }));
    }

    // ── The crowd: colour only, figures on hover ─────────────────────────────
    if (d.show.crowd && d.slot) {
      const bySlot = new Map(d.slot.zones.map((z) => [z.ref, z]));
      const zones = g.zones.map((z) => ({ ...z, now: bySlot.get(z.ref)! })).filter((z) => z.now);
      out.push(new ScatterplotLayer<(typeof zones)[number]>({
        id: 'event:zones',
        data: zones,
        pickable: true,
        getPosition: at,
        radiusUnits: 'meters',
        getRadius: (z) => Math.sqrt(z.areaM2 / Math.PI),
        getFillColor: (z) => rgba(LOS_TOKEN[z.now.los], z.now.persons ? LOS_ALPHA[z.now.los] : 0.05),
        stroked: true, lineWidthUnits: 'pixels',
        getLineWidth: (z) => (z.ref === d.hovered ? 2.5 : 1),
        getLineColor: (z) => rgba(LOS_TOKEN[z.now.los], z.ref === d.hovered ? 1 : 0.55),
        parameters: OVER,
        updateTriggers: { getFillColor: [ctx.theme, d.slot.at], getLineColor: [ctx.theme, d.slot.at, d.hovered], getLineWidth: [d.hovered] },
      }));
    }

    // ── Context, opt-in: every station and hospital nearby ────────────────────
    if (d.show.context) {
      out.push(...discMarker({ id: 'event:stations', data: d.stations, ctx, position: at, glyph: () => 'ambulance', ring: () => rgba('--app-info'), radius: 7, pickable: false }));
      out.push(...discMarker({ id: 'event:hospitals', data: d.hospitals, ctx, position: at, glyph: () => 'hospital', ring: () => rgba('--app-success'), radius: 9, pickable: false }));
    }

    // ── Exits: only during egress, only the ones over capacity ────────────────
    if (d.phase?.key === 'egress') {
      const hot = d.exits.filter((x) => x.exceeded);
      out.push(...discMarker({
        id: 'event:exits', data: hot, ctx, position: at, glyph: () => 'footprints',
        ring: () => rgba('--app-danger'), glyphColor: () => rgba('--app-danger'), radius: 10, pickable: true,
      }));
      out.push(label({
        id: 'event:exits', data: hot, ctx, position: at, offset: [0, 22], size: 10.5, mono: true, bold: true,
        text: (x) => `+${Math.round(x.marginPct)}%`, color: rgba('--app-danger'),
      }));
    }

    // ── The selected post's world: reach, where its crews come from, its hospital ──
    const reachOf = d.show.reach ? posts : sel ? [sel] : [];
    if (reachOf.length) {
      out.push(new ScatterplotLayer<EventPost>({
        id: 'event:reach',
        data: reachOf,
        getPosition: at,
        radiusUnits: 'meters', getRadius: d.reachM,
        getFillColor: (p) => rgba('--app-advisory', p === sel ? 0.12 : 0.05),
        stroked: true, lineWidthUnits: 'pixels', getLineWidth: (p) => (p === sel ? 2 : 1),
        getLineColor: rgba('--app-advisory', 0.55),
        parameters: OVER,
        updateTriggers: { getFillColor: [ctx.theme, sel?.ref], getLineWidth: [sel?.ref], getLineColor: theme },
      }));
    }
    if (sel?.from) {
      out.push(new ArcLayer<EventPost>({
        id: 'event:supply',
        data: [sel],
        getSourcePosition: (p) => at(p.from!),
        getTargetPosition: at,
        getSourceColor: rgba('--app-info', 0.9), getTargetColor: rgba('--app-advisory', 1),
        widthUnits: 'pixels', getWidth: 2.5, getHeight: 0.35,
        parameters: OVER, updateTriggers: { getSourceColor: theme, getTargetColor: theme },
      }));
      out.push(...discMarker({ id: 'event:sel-station', data: [sel.from], ctx, position: at, glyph: () => 'ambulance', ring: () => rgba('--app-info'), radius: 9, pickable: false }));
      out.push(label({ id: 'event:sel-station', data: [sel.from], ctx, position: at, offset: [0, 20], size: 10, text: (s) => s.name }));
    }

    // Moves in this phase: where a post came from.
    const moves = d.show.posts ? d.moves.filter((m) => m.phase === d.phase?.key && m.from) : [];
    if (moves.length) {
      out.push(new ArcLayer<EventMove>({
        id: 'event:moves',
        data: moves,
        getSourcePosition: (m) => at(m.from!),
        getTargetPosition: (m) => at(m.to),
        getSourceColor: rgba('--app-warning', 0.35), getTargetColor: rgba('--app-warning', 0.95),
        widthUnits: 'pixels', getWidth: 2.5, getHeight: 0.5,
        parameters: OVER, updateTriggers: { getSourceColor: theme, getTargetColor: theme },
      }));
    }

    // ── The focus of the night ───────────────────────────────────────────────
    out.push(...discMarker({
      id: 'event:focus', data: [g.focus], ctx, position: at, glyph: () => 'landmark',
      ring: () => rgba('--app-advisory-soft'), glyphColor: () => rgba('--app-advisory-soft'), radius: 11, pickable: false,
    }));
    out.push(label({ id: 'event:focus', data: [g.focus], ctx, position: at, offset: [0, -22], size: 10.5, bold: true, text: (f) => f.name }));

    // ── The posts: a numbered disc each, matching the list beside the map ─────
    if (posts.length) {
      const radius = (p: EventPost) => (p === sel ? 15 : p.ref === d.hovered ? 14 : 12);
      out.push(new ScatterplotLayer<EventPost>({
        id: 'event:posts',
        data: posts,
        pickable: true,
        getPosition: at,
        radiusUnits: 'pixels', getRadius: radius,
        getFillColor: rgba('--app-advisory'),
        stroked: true, lineWidthUnits: 'pixels',
        getLineWidth: (p) => (p === sel ? 3 : 2),
        getLineColor: (p) => (p === sel ? rgba('--app-text') : rgba('--app-panel')),
        parameters: OVER,
        updateTriggers: { getRadius: [sel?.ref, d.hovered], getLineWidth: [sel?.ref], getLineColor: [ctx.theme, sel?.ref], getFillColor: theme },
      }));
      out.push(new TextLayer<EventPost>({
        id: 'event:posts-num',
        data: posts,
        getPosition: at,
        getText: (p) => String(p.rank),
        getSize: (p) => (p === sel ? 14 : 12),
        sizeUnits: 'pixels',
        getColor: rgba('--app-on-accent'),
        fontFamily: fontStack('--font-mono'), fontWeight: 800,
        getTextAnchor: 'middle', getAlignmentBaseline: 'center',
        parameters: OVER,
        updateTriggers: { getSize: [sel?.ref], getColor: theme },
      }));
      if (sel) {
        out.push(label({
          id: 'event:post-sel', data: [sel], ctx, position: at, offset: [0, -28], size: 11, bold: true,
          text: (p) => `${p.name} · ${p.crew.label}`, color: rgba('--app-text'), triggers: [sel.ref],
        }));
      }
    }
    return out;
  },

  pick: (hit) => {
    if (hit.source !== 'deck') return null;
    const o = hit.object as { ref?: string; rank?: number; lng: number; lat: number; widthM?: number; areaM2?: number };
    if (!o?.ref) return null;
    const kind = o.rank != null ? 'post' : o.widthM != null ? 'exit' : o.areaM2 != null ? 'zone' : null;
    return kind ? { layerId: 'event', kind, id: o.ref, lngLat: [o.lng, o.lat], data: o } : null;
  },
});
