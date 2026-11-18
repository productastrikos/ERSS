/**
 * Major incidents and partner vehicles, as the console sees them.
 *
 * Both are read over REST and only pinged over the socket (`cluster:update`, `partner:update`):
 * the server decides what a cluster is, and a client that missed a ping is put right by the
 * next read. Vehicle positions are the exception. They move every second, so they arrive on
 * the socket like the ambulances' own, and the road ahead comes with every third frame.
 */

import { useEffect } from 'react';
import { api } from '../api';
import { onResync, onSocket } from '../socket';
import { createStore, useStore } from './createStore';
import type { MajorIncident, PartnerVehicle } from '../types';

export const clusterStore = createStore<{ items: MajorIncident[]; loaded: boolean }>({ items: [], loaded: false });
export const partnerVehicleStore = createStore<{ vehicles: PartnerVehicle[] }>({ vehicles: [] });

export async function loadClusters(): Promise<void> {
  try {
    clusterStore.set({ items: await api.clusters.list(), loaded: true });
  } catch { /* the next ping or poll tries again; a role without access simply sees none */ }
}

async function loadVehicles(): Promise<void> {
  try {
    const { vehicles } = await api.partner.vehicles();
    partnerVehicleStore.set({ vehicles });
  } catch { /* the position stream fills this in */ }
}

function receivePositions({ vehicles, withPaths }: { vehicles: PartnerVehicle[]; withPaths: boolean }) {
  partnerVehicleStore.update((s) => {
    if (withPaths) return { vehicles };
    const paths = new Map(s.vehicles.map((v) => [v.alertRef, v.path]));
    return { vehicles: vehicles.map((v) => ({ ...v, path: paths.get(v.alertRef) ?? null })) };
  });
}

let timer: ReturnType<typeof setTimeout> | null = null;
const soon = () => {
  if (timer) return;
  timer = setTimeout(() => { timer = null; void loadClusters(); }, 400);
};

let wired = false;
/** Once per console session. */
export function wirePartnerFeeds(): void {
  if (!wired) {
    wired = true;
    onSocket('cluster:update', soon);
    onSocket('partner:update', soon);
    onSocket('partner:positions', receivePositions);
    onSocket('sim:reset', () => {
      clusterStore.set({ items: [] });
      partnerVehicleStore.set({ vehicles: [] });
    });
    onResync(() => { void loadClusters(); void loadVehicles(); });
    // ETAs and hospital load move between pings; only while something is actually live.
    setInterval(() => {
      if (clusterStore.get().items.some((c) => !c.closedAt)) void loadClusters();
    }, 4000);
  }
  void loadClusters();
  void loadVehicles();
}

export const useClusters = () => useStore(clusterStore, (s) => s.items);
export const useCluster = (ref: string | null | undefined) =>
  useStore(clusterStore, (s) => (ref ? s.items.find((c) => c.ref === ref) ?? null : null));
export const usePartnerVehicles = () => useStore(partnerVehicleStore, (s) => s.vehicles);

/** A panel opened directly (a link, a reload) reads the record even if the list has moved on. */
export function useEnsureClusters(): void {
  useEffect(() => { void loadClusters(); }, []);
}
