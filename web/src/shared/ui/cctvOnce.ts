/**
 * How a detection's camera plays in CctvFeed: once and held on its last frame for a person
 * down (a loop would show them getting up again), else looped as before.
 */

import type { Detection } from '../../lib/types';

export interface CctvOnce {
  /** When the clip's first frame was "live" — the detection's start; every copy of the feed plays in step. */
  startedAt: string;
  /** Seconds into the clip the alarm fires: before it, the feed is the pre-alarm buffer. */
  bufferSec: number;
  thermal?: boolean;
}

export function feedOnce(d: Detection, cam: Detection['cameras'][number]): CctvOnce | null {
  return d.hold ? { startedAt: d.detectedAt, bufferSec: d.hold.downAtSec, thermal: cam.kind === 'thermal' } : null;
}
