/** Formatting the hospital and agency apps share. */

import type { PartnerAlert } from '../../lib/types';

export const mmss = (sec: number) => {
  const s = Math.max(0, Math.round(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

export const placeLine = (a: PartnerAlert) => (a.zoneName && a.zoneName !== a.place ? `${a.place} · ${a.zoneName}` : a.place);
