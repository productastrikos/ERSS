/**
 * Partner vehicles and the major-incident ring.
 *
 * Fire engines and patrols arriving at the scene are drawn as a disc with their agency's glyph
 * and a ring in their agency's colour, never as the 3D ambulance: the operator's first question
 * is "where are MY crews", and an ambulance must never have to be told apart from a fire engine
 * by reading its label. They carry their own dashed road, in their own colour.
 *
 * The ring is the one mark for several incidents that are one event. It is drawn around the
 * whole scene and labelled with what is inside it, so the room reads "one major incident",
 * not three unrelated columns of light that happen to be close together.
 */

import { PathLayer, ScatterplotLayer } from '@deck.gl/layers';
import { PathStyleExtension } from '@deck.gl/extensions';
import type { Layer } from '@deck.gl/core';
import type { MajorIncident, PartnerVehicle } from '../../../lib/types';
import { t } from '../../../lib/i18n';
import { defineLayer, type LayerContext } from '../layerRegistry';
import { rgba, type Rgba } from '../tokens';
import { discMarker, label, pulsePhase } from './kit';
import { metresPerPixel } from './vehicle3d';

type LngLat = [number, number];

export interface PartnersLayerData {
  vehicles: PartnerVehicle[];
  clusters: MajorIncident[];
}

export const EMPTY_PARTNERS: PartnersLayerData = { vehicles: [], clusters: [] };

const DASHED = new PathStyleExtension({ dash: true });
const ON_TOP = { depthCompare: 'always', depthWriteEnabled: false } as const;

/** Clear of the outermost incident, so the ring does not run through a marker. */
const RING_MARGIN_M = 170;

const tokenFor = (v: PartnerVehicle) => (v.party === 'POLICE' ? '--app-partner-police' : '--app-partner-fire');
const glyphFor = (v: PartnerVehicle) => (v.party === 'POLICE' ? 'shield' : v.unitKind === 'RESCUE' ? 'wrench' : 'flame');

const mmss = (sec: number) => {
  const s = Math.max(0, Math.round(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

function vehicleText(v: PartnerVehicle): string {
  if (v.state === 'enroute') return v.etaSec != null ? `${v.callsign} · ${mmss(v.etaSec)}` : v.callsign;
  return t('map.vehicle.onScene', { callsign: v.callsign });
}

export const partnersLayer = defineLayer<PartnersLayerData>({
  id: 'partners',
  group: 'operational',
  label: 'map.layer.partners',
  order: 96,
  defaultVisible: true,
  source: { kind: 'feed' },
  animated: (d) => d.clusters.some((c) => !c.closedAt),
  legend: [
    { label: 'map.legend.partnerFire', key: 'fire', swatch: { kind: 'dashed', token: '--app-partner-fire' } },
    { label: 'map.legend.partnerPolice', key: 'police', swatch: { kind: 'dashed', token: '--app-partner-police' } },
  ],

  deck: (data, ctx) => [...rings(data, ctx), ...roads(data, ctx), ...vehicles(data, ctx)],

  pick: (hit) => {
    if (hit.source !== 'deck') return null;
    const v = hit.object as PartnerVehicle | undefined;
    if (!v?.alertRef || !v.position) return null;
    return { layerId: 'partners', kind: 'incident', id: v.incidentRef, lngLat: v.position, data: v };
  },
});

function rings(data: PartnersLayerData, ctx: LayerContext): Layer[] {
  const live = data.clusters.filter((c) => !c.closedAt);
  if (!live.length) return [];
  const phase = ctx.reducedMotion ? 0.5 : pulsePhase(ctx, 2400);
  const radius = (c: MajorIncident) => c.radiusM + RING_MARGIN_M;
  const tone = (c: MajorIncident): Rgba => rgba(c.level === 'major' ? '--app-danger' : '--app-warning');
  // Tilted, the ring's far edge rises by less than its radius; the columns of light need the rest.
  const clear = Math.round(radius(live[0]) / metresPerPixel(ctx.zoom)) * 0.72 + 40;
  return [
    new ScatterplotLayer<MajorIncident>({
      id: 'partners:ring',
      data: live,
      getPosition: (c) => c.centre,
      getRadius: radius,
      radiusUnits: 'meters',
      stroked: true,
      filled: true,
      getFillColor: (c) => rgba(c.level === 'major' ? '--app-danger' : '--app-warning', 0.08),
      lineWidthUnits: 'pixels',
      getLineWidth: 2.5,
      getLineColor: tone,
      parameters: ON_TOP,
      updateTriggers: { getFillColor: [ctx.theme], getLineColor: [ctx.theme] },
    }),
    new ScatterplotLayer<MajorIncident>({
      id: 'partners:ring-pulse',
      data: live,
      getPosition: (c) => c.centre,
      getRadius: (c) => radius(c) * (1 + phase * 0.22),
      radiusUnits: 'meters',
      stroked: true,
      filled: false,
      lineWidthUnits: 'pixels',
      getLineWidth: 1.5,
      getLineColor: (c) => rgba(c.level === 'major' ? '--app-danger' : '--app-warning', (1 - phase) * 0.7),
      parameters: ON_TOP,
      updateTriggers: { getRadius: [ctx.time], getLineColor: [ctx.time, ctx.theme] },
    }),
    label<MajorIncident>({
      id: 'partners:ring',
      data: live,
      ctx,
      position: (c) => c.centre,
      text: (c) => t(c.level === 'major' ? 'map.partners.major' : 'map.partners.linked', { n: c.incidentCount, p: c.patients }),
      offset: [0, -Math.max(120, clear)],
      size: 13,
      bold: true,
      color: rgba('--app-danger'),
      triggers: [live.map((c) => `${c.incidentCount}|${c.patients}|${c.level}`).join(','), Math.round(clear)],
    }),
  ];
}

function roads(data: PartnersLayerData, ctx: LayerContext): Layer[] {
  const moving = data.vehicles.filter((v) => v.state === 'enroute' && (v.path?.length ?? 0) > 1);
  if (!moving.length) return [];
  return [
    new PathLayer<PartnerVehicle>({
      id: 'partners:road',
      data: moving,
      getPath: (v) => v.path as LngLat[],
      getColor: (v) => rgba(tokenFor(v), 0.9),
      getWidth: 3.5,
      widthUnits: 'pixels',
      capRounded: true,
      jointRounded: true,
      // PathStyleExtension's props are not in PathLayer's own type; spread them untyped.
      ...({ getDashArray: [2.4, 1.8], dashJustified: true } as object),
      extensions: [DASHED],
      parameters: ON_TOP,
      updateTriggers: { getColor: [ctx.theme] },
    }),
  ];
}

function vehicles(data: PartnersLayerData, ctx: LayerContext): Layer[] {
  if (!data.vehicles.length) return [];
  return [
    ...discMarker<PartnerVehicle>({
      id: 'partners:vehicle',
      data: data.vehicles,
      ctx,
      position: (v) => v.position,
      glyph: glyphFor,
      ring: (v) => rgba(tokenFor(v)),
      glyphColor: (v) => rgba(tokenFor(v)),
      radius: 13,
    }),
    label<PartnerVehicle>({
      id: 'partners:vehicle',
      data: data.vehicles.filter((v) => v.state === 'enroute'),
      ctx,
      position: (v) => v.position,
      text: vehicleText,
      offset: [0, 24],
      size: 11,
      bold: true,
      triggers: [data.vehicles.map(vehicleText).join(',')],
    }),
  ];
}
