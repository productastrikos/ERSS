/**
 * The dashboard's dock for what the live map would otherwise show inside itself.
 *
 * On the Dashboard the live map is one card among many, a few hundred pixels tall. A camera
 * feed anchored on the map or the live 999-call card in its corner was cut off by the card's
 * edges — the part the room most needed to see. Here they float over the page, bottom-left
 * above the status bar, side by side, and never clipped. The full live-operations page keeps
 * them on the map, where there is room.
 */

import { createPortal } from 'react-dom';
import type { Detection } from '../../../lib/types';
import { CctvFeedWall } from '../popups/IncidentCctvPopup';
import { LiveCallCard } from './LiveCallCard';

export function LiveDock({ feeds, onClose }: { feeds: Detection[]; onClose: (id: string) => void }) {
  if (typeof document === 'undefined') return null;
  return createPortal(
    <div className="live-dock">
      {feeds.length > 0 && <CctvFeedWall detections={feeds} onClose={onClose} />}
      <LiveCallCard />
    </div>,
    document.body,
  );
}
