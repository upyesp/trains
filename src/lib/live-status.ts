// The live-data health notice (ADR-0007). Shared by the calling-points page
// (subject: "this service") and the station board (subject: "this board"), so
// the sentence a reader sees is the same wherever RTT reports its health.
// Pure; no DOM.

import type { LiveStatus } from './types';

/** A one-sentence warning when RTT reports its live data as impaired for a
 *  response, else null. The response's own state comes first: schedule-only is
 *  the strongest statement (every time is just the timetable); an impaired
 *  national feed makes every expected time suspect but says nothing about
 *  this response in particular. `subject` names what the page shows — "this
 *  service", "this board" — and appears only in the schedule-only sentence. */
export function liveStatusNoticeFor(
  status: LiveStatus | null | undefined,
  subject: string,
): string | null {
  if (!status) return null;
  if (status.core === 'schedule-only') {
    return `No live data for ${subject} — showing scheduled times only.`;
  }
  if (status.core === 'degraded') return 'Live data is degraded — expected times may be unreliable.';
  if (status.networkRail === 'none') return 'Live data is unavailable — expected times may be unreliable.';
  if (status.networkRail === 'limited') return 'Live data is limited — expected times may be unreliable.';
  return null;
}
