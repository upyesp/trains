// Client controller for a service detail page. Imported by service/index.astro.
//
// The page is shareable: it reads ?id=<uniqueIdentity> from the URL, fetches the
// service's full public calling pattern from the Worker, and renders an
// accessible list of stop cards (mirroring the station board) - each stop's
// timetable time, expected time ("On time" when unchanged, else the expected
// time; "Cancelled" for cancelled stops) and platform. Refreshes every 30s
// (paused while the tab is hidden) to keep expected times live.
//
// The link from a station board carries ?from=<CRS> (the station the user was
// viewing). The header then shows THAT station's time and name instead of the
// origin's, and the calling-points list starts there: earlier stops are
// collapsed behind a "Show earlier calling points" disclosure button.

import { fmtClock, fmtDurationMin, fmtTime } from '../lib/format';
import { recordServiceVisit } from '../lib/history';
import { esc, platformChip } from '../lib/html';
import { onStationCrsReady, stationCrs, stationLabel, stationNameByCrs } from '../lib/station-codes';
import { parseUKTime } from '../lib/uk-time';
import type { CallingPoint, Platform, ServiceDetail, ServiceDetailResponse } from '../lib/types';

const REFRESH_MS = 30_000;
const DEFAULT_API = 'https://trains-api.upyesp.workers.dev';

/** Three-linked-circles share glyph (Lucide "share-2"), the standard on
 *  Android, Windows and Linux. */
const SHARE_ANDROID = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/><line x1="15.42" y1="6.51" x2="8.59" y2="10.49"/></svg>`;

/** Box-with-up-arrow share glyph (Lucide "share"), matching the Safari toolbar
 *  icon on iOS and macOS. */
const SHARE_APPLE = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8"/><polyline points="16 6 12 2 8 6"/><line x1="12" y1="2" x2="12" y2="15"/></svg>`;

/** The logo's "V with the vertical bar through it" — the brand mark used as
 *  the live train on the journey track. Same artwork, colours and rounded tile
 *  as the favicon (amber #f0b429 ground, navy #071f4d glyph): the V path is
 *  extracted verbatim from the favicon, re-centred in a square viewBox. */
// The train marker: just the favicon's "V" — the "I" bar that strikes
// through it on the logo is removed, and there is no tile (transparent
// background, the track line passes right through it). The outer edges are
// the favicon glyph's own; the bar's excursions are replaced by a flat
// vertex and the inner edges extended to their natural meeting point. The
// viewBox centres the glyph's bounding box (x 247–610, y 268–831) so the V
// sits exactly on the track's centreline. Filled with currentColor — see
// --train-v in the theme blocks.
const TRAIN_V_SVG = `<svg viewBox="227 248 403 603" aria-hidden="true" focusable="false"><path fill="currentColor" d="M247 268L247 425.55L247 474.03C247 481.65 245.736 490.89 247.637 498.27C250.075 507.73 255.766 517.03 259.753 525.81L282.753 576.49C307.463 630.94 332.54 685.11 357.247 739.55L376.247 781.42C379.604 788.82 384.309 796.58 386.363 804.56C388.426 812.57 387 822.72 387 831L470 831C470 822.72 468.574 812.57 470.637 804.56C472.691 796.58 477.396 788.82 480.753 781.42L499.753 739.55C524.46 685.11 549.537 630.94 574.247 576.49L597.247 525.81C601.234 517.03 606.925 507.73 609.363 498.27C611.264 490.89 610 481.65 610 474.03L610 425.55L610 268C602.83 277.54 599.368 292.03 594.691 303.26C584.298 328.2 574.062 353.22 563.691 378.18C542.33 429.58 521.1 481.05 499.691 532.42C490.213 555.17 479.727 577.64 471 600.73L428 701L386 600.73C377.273 577.64 366.787 555.17 357.309 532.42C335.9 481.05 314.67 429.58 293.309 378.18C282.938 353.22 272.702 328.2 262.309 303.26C257.632 292.03 254.17 277.54 247 268Z"/></svg>`;

/** Pick the OS-appropriate share icon.  Apple users (iOS / macOS) get the
 *  box-with-arrow glyph that matches Safari's share button; everyone else
 *  gets the three-linked-circles glyph standard on Android and the web. */
function shareIconHtml(): string {
  return /Mac|iPad|iPhone|iPod/.test(navigator.userAgent) ? SHARE_APPLE : SHARE_ANDROID;
}

const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

/** Format an ISO datetime's DATE as "27 July 2026", slicing the ISO verbatim so
 *  the displayed date never shifts with the viewer's timezone (mirrors fmtTime). */
function fmtDate(iso: string): string {
  const m = iso.slice(0, 10).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return '';
  return `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}`;
}

/** Scheduled journey duration between two ISO datetimes, via the shared
 *  fmtDurationMin ("1h 23m"). Empty when the times are missing or not in order. */
function fmtDuration(isoStart: string, isoEnd: string): string {
  const ms = parseUKTime(isoEnd) - parseUKTime(isoStart);
  if (!Number.isFinite(ms) || ms <= 0) return '';
  return fmtDurationMin(Math.round(ms / 60_000));
}

/** Lateness at a stop, in minutes, on the same element as its displayed
 *  timetable time: the recorded departure once the train has left (the stop
 *  cards' "Departed"), else its recorded arrival while it sits there (or at
 *  the destination, which only arrives), else the forecast. The recorded
 *  actual always beats the forecast. 0 when the times are unusable. */
function delayMinutesAt(p: CallingPoint): number {
  const sched = parseUKTime(p.scheduledTime);
  const exp = parseUKTime(p.actualDeparture ?? p.actualArrival ?? p.expectedTime);
  if (Number.isNaN(sched) || Number.isNaN(exp)) return 0;
  return Math.round((exp - sched) / 60_000);
}

/** Index of the calling point the user searched from: the first stop whose
 *  station matches the `from` CRS (resolved via the station-codes list, which
 *  may not be loaded on the first render — then this falls back to the origin
 *  and the list re-renders once the codes arrive). Falls back to 0 when `from`
 *  is absent or matches nothing, keeping the origin-centred behaviour. */
function boardPointIndex(d: ServiceDetail, from: string | null): number {
  if (!from) return 0;
  for (let i = 0; i < d.points.length; i++) {
    const p = d.points[i]!;
    if (stationCrs(p.station)?.toUpperCase() === from) return i;
  }
  return 0;
}

// ---- Pure HTML builders (escaped; safe against RTT-provided strings) ----

function backLinkHtml(from: string | null): string {
  if (!from) return `<a class="back-link" href="/">← All stations</a>`;
  // Full "Name (CRS)" label — a bare CRS is spelled out letter-by-letter by
  // screen readers. Falls back to the code until the stations list resolves;
  // onStationCrsReady re-renders this link once the full name is known.
  const name = stationNameByCrs(from) ?? from;
  return `<a class="back-link" href="/stations/${from.toLowerCase()}/">← Back to ${esc(stationLabel(name))} board</a>`;
}

/** Platform rendered with the shared .plat chip, wrapped for the stop card.
 *  When the stop's station code is known the chip number links to that
 *  station's platform board. */
function stopPlatform(p: Platform | null, station: string): string {
  // The visually-hidden label is what AT announces; the chip's own inline
  // "Platform" caption (aria-hidden) is the visible one.
  const srLabel = p
    ? '<span class="visually-hidden">Platform: </span>'
    : '<span class="visually-hidden">Platform not allocated</span>';
  const crs = stationCrs(station);
  const href =
    p && crs ? `/platform/?station=${encodeURIComponent(crs)}&platform=${encodeURIComponent(p.number)}` : undefined;
  return `<div class="stop-plat">${srLabel}${platformChip(p, href)}</div>`;
}

/** One stop's card HTML — exported for the regression tests. */
export function stopCard(p: CallingPoint, isLast: boolean): string {
  const sched = fmtTime(p.scheduledTime);

  // Top-left: timetable time (struck when this stop is cancelled).
  const timeInner = p.cancelled ? `<s>${esc(sched)}</s>` : esc(sched);
  const timeHtml =
    `<div class="stop-time"><span class="visually-hidden">Timetable </span><span class="time">${timeInner}</span></div>`;

  // Bottom-left: station name, the card's primary text. Only the station
  // name is a link — not the whole card — so it's obvious and hard to
  // trigger accidentally. The visually-hidden hint tells screen-reader
  // users what the link does.
  const href = `/?${new URLSearchParams({ station: p.station }).toString()}`;
  const stationHtml = `<div class="stop-station"><a class="stop-link" href="${href}"><span class="dest">${esc(p.station)}</span> <span class="visually-hidden">show departures from this station</span></a></div>`;

  // Top-right: the live status for this stop. The displayed time is always a
  // DEPARTURE time where the stop has one (matching other train boards):
  //  - "Departed" (departure actual) — the train has LEFT, at the recorded
  //    departure, never the arrival;
  //  - "Arrived" (arrival actual, no departure yet) — the train is sitting at
  //    the platform waiting to go;
  //  - "Expected" — not gone yet: the expected departure (arrival forecast at
  //    the terminus, which has no departure);
  //  - "Completed" (final stop, arrival actual) — the train finishes here;
  //  - no report at all (noReport) — "no live data": the train may be running
  //    late undetected, so we must NOT claim "on time".
  let expHtml: string;
  if (p.cancelled) {
    expHtml = `<div class="stop-exp cancel">Cancelled</div>`;
  } else {
    const schedStr = fmtTime(p.scheduledTime);
    const arr = p.actualArrival ? fmtTime(p.actualArrival) : null;
    const dep = p.actualDeparture ? fmtTime(p.actualDeparture) : null;
    const depSched = p.scheduledDeparture ? fmtTime(p.scheduledDeparture) : null;
    if (isLast && arr) {
      // Terminus: the arrival IS the only time this stop has.
      const cls = arr === schedStr ? 'on-time' : 'delay';
      expHtml = `<div class="stop-exp ${cls}">Completed ${arr === schedStr ? 'on time' : arr}</div>`;
    } else if (dep) {
      // On-time judgement against the scheduled DEPARTURE (the same element).
      const onTime = depSched != null && dep === depSched;
      expHtml = `<div class="stop-exp ${onTime ? 'on-time' : 'delay'}">Departed ${onTime ? 'on time' : dep}</div>`;
    } else if (arr) {
      // Arrived but not yet departed — RTT records the arrival before the
      // departure, so the train is sitting at the platform. Judged against
      // the scheduled ARRIVAL (the same element the timetable shows).
      const cls = arr === schedStr ? 'on-time' : 'delay';
      expHtml = `<div class="stop-exp ${cls}">Arrived ${arr === schedStr ? 'on time' : arr}</div>`;
    } else if (p.noReport) {
      const pointMs = parseUKTime(p.scheduledTime);
      const isPast = Number.isFinite(pointMs) && pointMs < Date.now();
      const prefix = isLast ? 'Completed' : isPast ? 'Departed' : 'Expected';
      expHtml = `<div class="stop-exp no-report">${prefix} — no live data</div>`;
    } else {
      const exp = fmtTime(p.expectedTime);
      const cls = exp === schedStr ? 'on-time' : 'delay';
      expHtml = `<div class="stop-exp ${cls}">Expected ${exp === schedStr ? 'on time' : exp}</div>`;
    }
  }

  // data-id keys focus restoration across the 30s refresh (station names are
  // unique along one calling pattern).
  return `<li class="stop-item" data-id="${esc(p.station)}"><div class="stop">${timeHtml}${stationHtml}${expHtml}${stopPlatform(p.platform, p.station)}</div></li>`;
}

function stopsHtml(d: ServiceDetail, boardIdx: number, earlierOpen: boolean): string {
  // A real <ol> (the route is an ordered sequence) of stop cards, mirroring the
  // station board's .svc rows so the two lists share a visual language. The
  // "Calling Points" heading — visually hidden; the share button that took its
  // visible spot now lives below the header's "Next stop" line — is the list's
  // accessible name (aria-labelledby); each value also carries a
  // visually-hidden field label for screen readers.
  //
  // When the user came from a mid-journey station, the list STARTS at that
  // station; earlier stops sit in a separate list collapsed behind a
  // disclosure button (APG pattern: aria-expanded + aria-controls, the hidden
  // attribute removes the collapsed stops from the accessibility tree).
  //
  // Each list lives in a track-wrap div hosting the decorative journey track
  // and the V marker (both aria-hidden — see trackWrap). The earlier wrapper
  // carries the collapsed state too, so its track disappears with its stops.
  const earlier = d.points.slice(0, boardIdx);
  const rest = d.points.slice(boardIdx);
  const main = rest
    .map((p, i) => stopCard(p, i === rest.length - 1))
    .join('');
  if (boardIdx === 0) return trackWrap('main', `<ol class="stops" aria-labelledby="stops-title">${main}</ol>`);
  const btn = `<button type="button" class="earlier-btn" id="earlier-btn" aria-expanded="${earlierOpen}" aria-controls="earlier-stops">${earlierOpen ? 'Hide' : 'Show'} earlier calling points</button>`;
  // Each earlier card carries its index as --i, the CSS stagger variable the
  // animated disclosure uses (see .earlier-anim in global.css): opening
  // rises top-down, closing sinks bottom-up.
  const earlierList = `<ol class="stops earlier-stops" id="earlier-stops" aria-label="Earlier calling points">${earlier
    .map((p, i) => stopCard(p, false).replace('<li class="stop-item">', `<li class="stop-item" style="--i:${i}">`))
    .join('')}</ol>`;
  return `${btn}${trackWrap('earlier', earlierList, !earlierOpen)}${trackWrap('main', `<ol class="stops" aria-labelledby="stops-title">${main}</ol>`)}`;
}

/** Decorative wrapper hosting one list plus the journey track: the logo's
 *  vertical bar (broken where the train has passed, solid ahead) and the
 *  logo's V riding it as the train. Everything here is aria-hidden — the
 *  header's "Next stop" line and the stop cards' own statuses already tell
 *  screen-reader users where the train is, so the graphics stay silent and
 *  the spoken flow is exactly as before. Geometry (split point, V position)
 *  is applied by layTrack after render. */
function trackWrap(cls: string, inner: string, hidden = false): string {
  return `<div class="track-wrap ${cls}"${hidden ? ' hidden' : ''}>`
    + `<div class="track track-done" aria-hidden="true"></div>`
    + `<div class="track track-todo" aria-hidden="true"></div>${inner}`
    + `<div class="train-v" aria-hidden="true">${TRAIN_V_SVG}</div></div>`;
}

/** The headline delay chip — "+N min at <station>"; empty when on time or
 *  early. WHERE it is measured follows the page's anchor (ADR-0007): searched
 *  from a mid-run station (`from=WSB`), it is the lateness at THAT station —
 *  the figure the station's own board shows and the one that user boards by.
 *  It used to be the destination's arrival lateness, which shrinks with every
 *  minute of recovery the forecast assumes: on 2026-12-01 a train 36 min late
 *  at Westbury (National Rail) showed "+4" because Paignton was forecast to
 *  claw it back. From the origin it stays the destination's arrival lateness —
 *  the origin's own departure lateness is 0 until the train leaves and mere
 *  history afterwards. Either way the recorded actual beats the forecast
 *  (delayMinutesAt). */
export function statusChip(d: ServiceDetail, boardIdx = 0): string {
  if (d.cancelled) return `<span class="chip cancel">Cancelled</span>`;
  const last = d.points[d.points.length - 1];
  // A cancelled boarding stop says nothing about the user's journey, so it
  // falls back to the destination like the origin does.
  const board = boardIdx > 0 ? d.points[boardIdx] : undefined;
  const anchor = board && !board.cancelled ? board : last;
  if (anchor && !anchor.cancelled) {
    const mins = delayMinutesAt(anchor);
    if (mins > 0) return `<span class="chip delay">+${mins} min at ${esc(anchor.station)}</span>`;
  }
  return '';
}

/** A one-sentence warning when RTT reports its live data as impaired for this
 *  response, else null. The service's own state comes first: schedule-only is
 *  the strongest statement (every time is just the timetable); an impaired
 *  national feed makes every expected time suspect but says nothing about
 *  this service in particular. Exported for the regression tests. */
export function liveStatusNotice(d: ServiceDetail): string | null {
  const s = d.liveStatus;
  if (!s) return null;
  if (s.core === 'schedule-only') return 'No live data for this service — showing scheduled times only.';
  if (s.core === 'degraded') return 'Live data is degraded — expected times may be unreliable.';
  if (s.networkRail === 'none') return 'Live data is unavailable — expected times may be unreliable.';
  if (s.networkRail === 'limited') return 'Live data is limited — expected times may be unreliable.';
  return null;
}

/** The origin's departure status: past (Departed on time / Departed at HH:MM)
 *  or future (Scheduled HH:MM). Uses the client clock for now. The recorded
 *  departure actual (the origin only departs — it has no arrival) beats the
 *  forecast once the train has gone; with no report at all we say so rather
 *  than claiming "on time". */
function serviceStatus(d: ServiceDetail): string {
  const origin = d.points[0];
  if (!origin || !origin.scheduledTime) return '';
  const sched = origin.scheduledTime;
  const actual = origin.actualDeparture;
  const exp = origin.expectedTime;
  const schedMs = parseUKTime(sched);
  if (actual || schedMs <= Date.now()) {
    if (actual) return actual === sched ? 'Departed on time' : `Departed at ${fmtTime(actual)}`;
    if (origin.noReport) return 'Departed — no live data';
    return exp === sched ? 'Departed on time' : `Departed at ${fmtTime(exp)}`;
  }
  return `Scheduled ${fmtTime(sched)}`;
}

/** The next station the train is due to call at — the first calling point
 *  AFTER the origin that the train hasn't passed yet. A stop counts as passed
 *  when it has a recorded actual (arrival or departure — a stop with an actual
 *  is definitely behind the train, even if it ran early), or, with no live
 *  report at all, once its SCHEDULED time has passed (mirrors the stop card's
 *  "Departed — no live data" heuristic). Any other stop is still to come even
 *  when its scheduled time has passed — the train may be running late, and the
 *  stop card shows its "Expected" time, so the header must agree with the
 *  list below it. The origin itself is skipped: while the train still sits
 *  there the header already shows its departure, so repeating it as "Next
 *  stop" wastes space — the stop after the origin is the useful next call.
 *  Null when no stop remains (journey completed). */
export function nextStop(d: ServiceDetail): CallingPoint | null {
  const now = Date.now();
  for (let i = 1; i < d.points.length; i++) {
    const p = d.points[i]!;
    if (p.actualArrival || p.actualDeparture) continue;
    if (p.noReport) {
      const ms = parseUKTime(p.scheduledTime);
      if (Number.isFinite(ms) && ms < now) continue;
    }
    return p;
  }
  return null;
}

/** Where the train is now, for the journey track's V marker — derived from the
 *  SAME passed/not-passed rules as the header's "Next stop" (nextStop above).
 *  Returns the anchor stop's index plus, when the train is between stations, a
 *  clamped 0..1 progress fraction from the previous stop towards it (judged on
 *  the recorded/expected times, so a late train slides realistically). Null
 *  when the train rests AT the anchor: origin not yet departed, arrived at a
 *  stop (its ring is then replaced by the V), or the journey complete. */
export function trainPosition(d: ServiceDetail): { idx: number; frac: number | null } {
  const pts = d.points;
  if (pts.length === 0) return { idx: 0, frac: null };
  const now = Date.now();
  // Resting at the origin: no recorded departure and the timetable still says
  // future — the stop card's own heuristic (past-due with no report is gone).
  const origin = pts[0]!;
  if (!origin.actualDeparture && parseUKTime(origin.scheduledTime) > now) return { idx: 0, frac: null };
  // Resting at a stop: arrival recorded, departure not yet (includes the terminus).
  for (let i = 1; i < pts.length; i++) {
    const p = pts[i]!;
    if (p.actualArrival && !p.actualDeparture) return { idx: i, frac: null };
  }
  // En route: slide along the section between the last passed station and the
  // next one, in proportion to the elapsed/total time.
  const next = nextStop(d);
  if (!next) return { idx: pts.length - 1, frac: null }; // complete (no-report terminus)
  const nextIdx = pts.indexOf(next);
  let fromIdx = -1;
  for (let i = nextIdx - 1; i >= 0; i--) {
    const p = pts[i]!;
    // The origin always anchors the section: reaching the en-route branch at
    // all means it has gone (actual recorded, or past-due per the same
    // heuristic the stop card and header status use).
    if (p.actualDeparture || p.actualArrival || i === 0) {
      fromIdx = i;
      break;
    }
  }
  const from = fromIdx >= 0 ? pts[fromIdx] : undefined;
  const fromT = from ? parseUKTime(from.actualDeparture ?? from.actualArrival ?? from.expectedTime) : NaN;
  const toT = parseUKTime(next.expectedTime);
  if (Number.isFinite(fromT) && Number.isFinite(toT) && toT > fromT) {
    const frac = (now - fromT) / (toT - fromT);
    return { idx: nextIdx, frac: Math.min(0.92, Math.max(0.08, frac)) };
  }
  return { idx: nextIdx, frac: null };
}

function headerHtml(d: ServiceDetail, boardIdx: number): string {
  // The header anchors on the station the user searched from: its timetable
  // time (a departure where it has one — the only element RTT advertises at
  // pass-through stops) and its name with the official code. Searching from
  // the origin renders exactly the old header.
  const board = d.points[boardIdx] ?? d.points[0];
  const boardTime = board ? fmtTime(board.scheduledTime) : '';
  const boardIsLast = board != null && boardIdx >= d.points.length - 1;
  // Journey summary: scheduled duration · number of stops · coach count. The
  // journey runs from the station the user searched from (boardIdx) to the
  // destination — "Stops" excludes that station (you board there - it's not a
  // stop you travel to); each part drops out when its data is absent. Searching
  // from the origin keeps the full-journey figures.
  const lastScheduled = d.points[d.points.length - 1]?.scheduledTime ?? '';
  const journey = fmtDuration(board?.scheduledTime ?? '', lastScheduled);
  // When the user searched a mid-journey station, the journey time runs from
  // THERE to the destination — label it so it can't be mistaken for the
  // origin's full run (mirrors the boards page "from … to …" treatment).
  const route =
    journey && boardIdx > 0 && board
      ? ` From ${esc(stationLabel(board.station))} to ${esc(stationLabel(d.destination))}`
      : '';
  const stopCount = Math.max(0, d.points.length - boardIdx - 1);
  const stops = stopCount > 0 ? `${stopCount} ${stopCount === 1 ? 'stop' : 'stops'}` : '';
  const coaches = d.coaches ? `${d.coaches} ${d.coaches === 1 ? 'coach' : 'coaches'}` : '';
  // Journey summary first, the operator last — the same order as the board rows.
  const sub = [journey + route, stops, coaches, d.operator].filter(Boolean).map(esc).join(' · ');
  const date = d.points[0] ? fmtDate(d.points[0].scheduledTime) : '';
  const chip = statusChip(d, boardIdx);
  const notice = liveStatusNotice(d);
  const status = serviceStatus(d);
  const next = nextStop(d);
  const last = d.points[d.points.length - 1];
  const journeyCompleted =
    !next && last != null && (last.actualArrival != null || last.actualDeparture != null || parseUKTime(last.scheduledTime) <= Date.now());
  let completionSuffix = '';
  if (journeyCompleted && last) {
    // The recorded actual (if TRUST reported it) is the truth; otherwise the
    // forecast. Only claim a result when we actually have one — with no report
    // at all (noReport and no forecast) there is nothing to say.
    const lastTime =
      last.actualArrival ?? last.actualDeparture ?? (last.expectedTime !== last.scheduledTime ? last.expectedTime : null);
    if (lastTime) {
      const diff = (parseUKTime(lastTime) - parseUKTime(last.scheduledTime)) / 60_000;
      const completedTime = fmtTime(lastTime);
      if (Math.abs(diff) < 1) completionSuffix = `, completed on time at ${completedTime}`;
      else if (diff > 0) completionSuffix = `, completed late at ${completedTime}`;
      else completionSuffix = `, completed early at ${completedTime}`;
    } else if (last.noReport) {
      completionSuffix = ' — no live data';
    }
  }
  // The page's h1: the board station's time + name to the destination. When
  // the board station IS the destination the service is arriving there, so the
  // heading reads as an arrival instead of a dangling "X to X".
  const boardName = stationLabel(board?.station ?? d.origin);
  let title: string;
  if (boardIsLast) {
    title = boardTime ? `${boardTime} arrival at ${esc(boardName)}` : esc(boardName);
  } else {
    title = `${boardTime ? `${boardTime} ` : ''}${esc(boardName)} to ${esc(stationLabel(d.destination))}`;
  }
    // The share control sits below the "Next stop" line rather than at the top
    // of the section: users reported never noticing it in its old spot beside
    // the hidden heading. It renders unconditionally (with no next stop it
    // simply moves up a line) and stays inside .service-head, where render()'s
    // refresh focus-restore finds it. The visually-hidden "Calling Points"
    // heading keeps its place ahead of the stop list it names.
  return `
    <h1 class="service-title" id="service-title">${title}</h1>
    <h2 class="stops-title visually-hidden" id="stops-title">Calling Points</h2>
    ${status ? `<p class="service-sub">Status${boardIdx > 0 ? ` (from ${esc(d.origin)})` : ''}: ${status}${completionSuffix}</p>` : ''}
    ${notice ? `<p class="service-notice">${esc(notice)}</p>` : ''}
    ${next ? `<p class="service-sub">Next stop: ${esc(stationLabel(next.station))}${next.noReport ? ' — no live data' : `, expected ${fmtTime(next.expectedTime)}`}</p>` : ''}
    <div class="share-row">
      <button type="button" class="share-btn">Share this train${shareIconHtml()}</button>
      <span class="share-status" role="status" aria-live="polite"></span>
    </div>
    ${sub ? `<p class="service-sub">${sub}</p>` : ''}
    ${date ? `<p class="service-date">${date}</p>` : ''}
    ${chip ? `<p class="service-status">${chip}</p>` : ''}`;
}

const NO_ID = 'No service specified. Open a service from a station board.';
const NOT_FOUND = 'We couldn\u2019t find that service. It may have run too long ago, or the link may be wrong.';
const ERROR_MSG = 'Couldn\u2019t load this service. We\u2019ll keep trying.';
const EMPTY = 'No calling points are available for this service.';
const LOADING = 'Loading service\u2026';

interface State {
  id: string | null;
  from: string | null;
  apiBase: string;
  mock: boolean;
  prev: ServiceDetail | null;
  asAtMs: number | null;
  recorded: boolean;
  /** Whether the earlier calling points are expanded. Survives the 30s
   *  re-renders so a user's choice isn't undone by a refresh. */
  earlierOpen: boolean;
}

interface Elements {
  back: HTMLElement;
  head: HTMLElement;
  body: HTMLElement;
  asOf: HTMLElement;
  staleNote: HTMLElement;
  announcer: HTMLElement | null;
}

export function initServiceDetail(root: HTMLElement): void {
  const apiBase = root.dataset.api ?? DEFAULT_API;
  const mock = root.dataset.mock === 'true';

  const params = new URLSearchParams(window.location.search);
  const id = params.get('id');
  const fromParam = params.get('from');
  const from = fromParam && /^[A-Za-z]{3}$/.test(fromParam) ? fromParam.toUpperCase() : null;
  // ADR-0006: arriving from an Arrivals tab (dir=arrivals) the user is looking
  // BACKWARDS along the run, so the earlier calling points start expanded.
  // Every other entry path keeps the collapsed default.
  const dirParam = params.get('dir');

  const back = document.getElementById('svc-back');
  const head = document.getElementById('svc-head');
  const body = document.getElementById('svc-body');
  const asOf = document.getElementById('as-of');
  const staleNote = document.getElementById('stale-note');
  const announcer = document.getElementById('svc-announcer');
  if (!back || !head || !body || !asOf || !staleNote) return;
  const els: Elements = { back, head, body, asOf, staleNote, announcer };

  /** Polite one-shot announcements (first load, empty, not-found, outage —
   *  ADR-0002 discipline: meaningful events only, never routine refreshes). */
  function announceDetail(message: string): void {
    if (!els.announcer) return;
    els.announcer.textContent = '';
    requestAnimationFrame(() => {
      if (els.announcer) els.announcer.textContent = message;
    });
  }

  // Announcement state: confirm the FIRST successful load, stay silent on
  // routine ticks, announce only the RISING edge of an outage or of the live
  // data degrading.
  let loadAnnounced = false;
  let wasError = false;
  let lastLiveNotice: string | null = null;

  const state: State = {
    id,
    from,
    apiBase,
    mock,
    prev: null,
    asAtMs: null,
    recorded: false,
    earlierOpen: dirParam === 'arrivals',
  };

  // Journey track state: the current detail + board index (re-layout on
  // resize/font swap) and the last split positions, so on a refresh the V
  // glides from where it was instead of teleporting.
  let current: ServiceDetail | null = null;
  let curBoardIdx = 0;
  let splitMain: number | null = null;
  let splitEarlier: number | null = null;

  // Earlier-list disclosure animation state: a token invalidating any
  // in-flight motion (every re-click and every 30s re-render bumps it), the
  // rAF loop id, the direction of the running animation ('idle' when
  // none — see animateEarlier), and the list's full open height (measured on
  // a fresh start, reused when a reverse needs the target).
  let animToken = 0;
  let animRaf = 0;
  let animPhase: 'idle' | 'open' | 'close' = 'idle';
  let animFull = 0;

  els.back.innerHTML = backLinkHtml(state.from);

  async function shareService(): Promise<void> {
    const url = window.location.href;
    const text = `I'm on this train: ${url}`;
    const status = els.head.querySelector('.share-status');
    try {
      if (typeof navigator.share === 'function') {
        await navigator.share({ title: document.title, text });
      } else if (navigator.clipboard) {
        await navigator.clipboard.writeText(text);
        flashStatus(status, 'Link copied to clipboard');
      } else {
        flashStatus(status, 'Copying the link isn\u2019t available here \u2014 use the address bar.');
      }
    } catch {
      // The user dismissed the native share sheet; nothing to do.
    }
  }

  function flashStatus(el: Element | null, msg: string): void {
    if (!(el instanceof HTMLElement)) return;
    el.textContent = msg;
    window.setTimeout(() => {
      if (el.textContent === msg) el.textContent = '';
    }, 2500);
  }

  // Share button (delegated on the persistent header; the button itself is
  // re-created every refresh). Web Share API -> native sheet; clipboard copy as
  // a desktop fallback, announced via the button's polite status region.
  els.head.addEventListener('click', (event: Event) => {
    if (!(event.target instanceof Element)) return;
    if (!(event.target.closest('.share-btn') instanceof HTMLElement)) return;
    void shareService();
  });

  if (!id) {
    // Keep the page's h1: the error state must not leave a headingless page.
    els.head.innerHTML = '<h1 class="service-title">Service details</h1>';
    els.body.innerHTML = `<p class="board-msg">${NO_ID}</p>`;
    return;
  }

  els.body.innerHTML = `<p class="board-msg">${LOADING}</p>`;

  // `id` is narrowed to string here; capture it so the hoisted closures below
  // see a definite `string` (TS does not preserve guard narrowing inside
  // hoisted function declarations).
  const serviceId: string = id;

  async function fetchDetail(): Promise<{ resp: ServiceDetailResponse | null; notFound: boolean }> {
    if (state.mock) return { resp: mockDetailResponse(serviceId), notFound: false };
    try {
      const res = await fetch(`${state.apiBase}/service?id=${encodeURIComponent(serviceId)}`, {
        headers: { Accept: 'application/json' },
      });
      if (res.status === 404) return { resp: null, notFound: true };
      if (!res.ok) return { resp: null, notFound: false };
      return { resp: (await res.json()) as ServiceDetailResponse, notFound: false };
    } catch {
      return { resp: null, notFound: false };
    }
  }

  // "Show/Hide earlier calling points" disclosure (delegated on the list
  // container; the button itself is re-created on every refresh). APG
  // disclosure: toggling flips aria-expanded and the button's own label, so
  // screen readers hear the state change and the new name on the focused
  // button. The list then animates open/closed (animateEarlier); with
  // prefers-reduced-motion the toggle is instant, as it always was.
  els.body.addEventListener('click', (event: Event) => {
    const btn = (event.target as Element | null)?.closest('.earlier-btn') as HTMLButtonElement | null;
    if (!btn) return;
    state.earlierOpen = !state.earlierOpen;
    btn.setAttribute('aria-expanded', String(state.earlierOpen));
    btn.textContent = state.earlierOpen ? 'Hide earlier calling points' : 'Show earlier calling points';
    animateEarlier(state.earlierOpen);
  });

  // Re-measure the journey track when the layout shifts under it (viewport
  // changes, late font swap). No glide on these — the train hasn't moved.
  window.addEventListener('resize', () => {
    if (current) layTrack(current, curBoardIdx, null, null);
  });
  void document.fonts?.ready.then(() => {
    if (current) layTrack(current, curBoardIdx, null, null);
  });

  /** Ring centres (the track's stations) inside a wrapper, plus the wrapper's
   *  own top in a shared frame so the bridge between the two windows lines up.
   *  The ring anchors to the STATION cell, not the card: on phones the card
   *  stacks time / station / chip, so its centre lies below the station name
   *  (card centres would gap the origin ring, tail past the destination ring
   *  and park the V below the name). The station cell spans the full card
   *  width on phones and sits centred in the single desktop row, so its
   *  centre matches the drawn ring at every breakpoint. `live` measures
   *  rendered rects instead of layout offsets — rects follow the cards'
   *  slide transforms — so the same layout can run per frame while the
   *  earlier-list disclosure animates.
   */
  interface RingGeo { lis: HTMLElement[]; ys: number[]; top: number; bottom: number }
  type Measure = (wrap: HTMLElement) => { top: number; g: RingGeo };
  const geoStatic = (wrap: HTMLElement): RingGeo => {
    const lis = Array.from(wrap.querySelectorAll<HTMLElement>('.stop-item'));
    const ys = lis.map((li) => {
      const st = li.querySelector<HTMLElement>('.stop-station');
      return st ? li.offsetTop + st.offsetTop + st.offsetHeight / 2 : li.offsetTop + li.offsetHeight / 2;
    });
    return { lis, ys, top: ys[0]!, bottom: ys[ys.length - 1]! };
  };
  const geoLive = (wrap: HTMLElement): RingGeo => {
    const lis = Array.from(wrap.querySelectorAll<HTMLElement>('.stop-item'));
    const wrapTop = wrap.getBoundingClientRect().top;
    const ys = lis.map((li) => {
      const el = li.querySelector<HTMLElement>('.stop-station') ?? li;
      const r = el.getBoundingClientRect();
      return r.top - wrapTop + r.height / 2;
    });
    return { lis, ys, top: ys[0]!, bottom: ys[ys.length - 1]! };
  };
  // Both wrappers measured in the same frame: layout offsets (ordinary
  // renders) or viewport rects (the disclosure animation).
  const measureStatic: Measure = (wrap) => ({ top: wrap.offsetTop, g: geoStatic(wrap) });
  const measureLive: Measure = (wrap) => ({ top: wrap.getBoundingClientRect().top, g: geoLive(wrap) });

  /** Position the journey track's break (broken behind the train, solid
   *  ahead) and the V marker, from measured ring geometry. Decorative only —
   *  every element is aria-hidden, the header's "Next stop" line stays the
   *  spoken source of truth. prevMain/prevEarlier are the split positions
   *  from before the list was rebuilt: painting them first (transitions off)
   *  then the new values makes the V glide station-to-station on refresh
   *  instead of teleporting. `measure` is injectable so the same layout can
   *  run per frame while the earlier-list disclosure animates; earlierVisible
   *  says whether the earlier list is on screen (during a collapse it still
   *  is, though state.earlierOpen has already flipped). */
  function layout(
    d: ServiceDetail,
    boardIdx: number,
    prevMain: number | null,
    prevEarlier: number | null,
    measure: Measure,
    earlierVisible: boolean,
  ): void {
    const main = els.body.querySelector<HTMLElement>('.track-wrap.main');
    if (!main) return;
    const earlier = els.body.querySelector<HTMLElement>('.track-wrap.earlier');
    if (d.cancelled) {
      // A cancelled run never started: no track, no train.
      for (const w of [main, earlier]) w?.classList.add('no-track');
      return;
    }
    const pos = trainPosition(d);
    // The V's RENDERED progress along a section never comes closer than 20%
    // to a station: approaching, it holds at 80% until the train actually
    // arrives (then it sits on the ring), and on departure it reappears at
    // 20% and holds there until real progress catches up. Display only —
    // trainPosition still reports the true fraction.
    const f = pos.frac == null ? null : Math.min(0.8, Math.max(0.2, pos.frac));
    const mMain = measure(main);
    const gMain = mMain.g;
    const mEarlier = earlier != null && earlierVisible ? measure(earlier) : null;
    const gEarlier = mEarlier?.g ?? null;
    if (gEarlier) {
      // Bridge the button row: the main window's track extends up through the
      // "Show earlier" button to the last earlier ring, so the line is
      // continuous from the origin ring to the destination ring with no
      // missing stretch between the two lists.
      gMain.top = mEarlier!.top + gEarlier.bottom - mMain.top;
    }

    let role: 'main' | 'earlier' = pos.idx >= boardIdx ? 'main' : 'earlier';
    if (role === 'earlier' && !gEarlier) role = 'main'; // window closed → pin above it

    // Defaults: the main window's track is all ahead of the train; an open
    // earlier window's is all behind it.
    let mainSplit = gMain.top;
    let earlierSplit = gEarlier ? gEarlier.bottom : null;
    let mainHere = -1;
    let earlierHere = -1;
    let mainShowV = true;
    if (role === 'main') {
      const i = pos.idx - boardIdx;
      if (i < 0 || (i === 0 && pos.frac != null && !gEarlier)) {
        // The train's section lies inside the closed earlier list (or the
        // train is still short of the first visible stop): with no stub to
        // rest on, pinning the V to the track's top would put it ON the
        // first ring — falsely claiming the train is at that station. Keep
        // the V hidden; the all-solid visible track and the header's "Next
        // stop" line tell the story. Expanding the earlier list reveals the
        // V at its true spot.
        mainSplit = gMain.top;
        mainShowV = false;
      } else if (pos.frac == null) {
        mainSplit = gMain.ys[i]!;
        mainHere = i;
      } else if (i > 0) {
        mainSplit = gMain.ys[i - 1]! + f! * (gMain.ys[i]! - gMain.ys[i - 1]!);
      } else {
        // i === 0 with a fraction and the earlier list open: the train is on
        // the bridged section between the last earlier stop and the first
        // visible one — interpolate along the bridge.
        mainSplit = gMain.top + f! * (gMain.ys[0]! - gMain.top);
      }
    } else if (gEarlier) {
      if (pos.frac == null) {
        earlierSplit = gEarlier.ys[pos.idx]!;
        earlierHere = pos.idx;
      } else {
        earlierSplit = gEarlier.ys[pos.idx - 1]! + f! * (gEarlier.ys[pos.idx]! - gEarlier.ys[pos.idx - 1]!);
      }
    }

    const apply = (
      wrap: HTMLElement,
      g: { top: number; bottom: number },
      split: number,
      prev: number | null,
      showV: boolean,
    ): number => {
      const done = wrap.querySelector<HTMLElement>('.track-done');
      const todo = wrap.querySelector<HTMLElement>('.track-todo');
      const v = wrap.querySelector<HTMLElement>('.train-v');
      if (!done || !todo || !v) return split;
      const s = Math.min(g.bottom, Math.max(g.top, split));
      const paint = (t: number) => {
        done.style.top = `${g.top}px`;
        done.style.height = `${Math.max(0, t - g.top)}px`;
        todo.style.top = `${t}px`;
        todo.style.height = `${Math.max(0, g.bottom - t)}px`;
        v.style.top = `${t}px`;
      };
      v.style.visibility = showV ? 'visible' : 'hidden';
      if (prev != null) {
        wrap.classList.add('no-anim');
        paint(prev);
        void wrap.offsetWidth; // reflow so the old position is committed
        wrap.classList.remove('no-anim');
      }
      paint(s);
      return s;
    };

    splitMain = apply(main, gMain, mainSplit, prevMain, role !== 'earlier' && mainShowV);
    if (earlier && gEarlier) {
      splitEarlier = apply(earlier, gEarlier, earlierSplit!, role === 'earlier' ? prevEarlier : null, role === 'earlier');
    }

    // While the V rests AT a station, that station's ring yields to the V.
    gMain.lis.forEach((li, i) => li.classList.toggle('train-here', i === mainHere));
    if (gEarlier) gEarlier.lis.forEach((li, i) => li.classList.toggle('train-here', i === earlierHere));
  }

  /** Ordinary renders: layout-offset geometry and the disclosure state from
   *  State (the 30s refresh, the initial render, resize/font re-layouts). */
  function layTrack(d: ServiceDetail, boardIdx: number, prevMain: number | null, prevEarlier: number | null): void {
    layout(d, boardIdx, prevMain, prevEarlier, measureStatic, state.earlierOpen);
  }

  // ---- Animated "Show/Hide earlier calling points" disclosure ------------
  // The list's height opens/closed (see .track-wrap.earlier-anim in
  // global.css) while each card slides up into place (open — staggered
  // top-down so each card climbs just as the reveal reaches it) or sinks out
  // (close — bottom-up, the cards nearest the collapsing edge leave first),
  // and the track + V are re-laid every frame from live rects so the line
  // stays glued to the moving rings. All classes/inline styles are transient;
  // prefers-reduced-motion skips straight to the instant toggle.

  /** Invalidate any in-flight disclosure animation (re-click or re-render). */
  function cancelAnim(): void {
    animToken += 1;
    if (animRaf !== 0 && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(animRaf);
    animRaf = 0;
    animPhase = 'idle';
  }

  /** Settle the disclosure to its final state with no leftover styles.
   *  `open` = the list ends visible. */
  function finishAnim(open: boolean): void {
    const wrap = els.body.querySelector<HTMLElement>('.track-wrap.earlier');
    const list = wrap?.querySelector<HTMLElement>('.earlier-stops');
    if (!wrap || !list) return;
    list.classList.remove('opening', 'open', 'closing');
    list.style.height = '';
    list.style.removeProperty('--count');
    list.inert = false;
    list.hidden = !open;
    wrap.hidden = !open;
    wrap.classList.remove('earlier-anim');
    for (const w of els.body.querySelectorAll<HTMLElement>('.track-wrap')) w.classList.remove('no-anim');
    animPhase = 'idle';
  }

  /** Show (open) or hide (close) the earlier calling points. */
  function animateEarlier(open: boolean): void {
    const wrap = els.body.querySelector<HTMLElement>('.track-wrap.earlier');
    const list = wrap?.querySelector<HTMLElement>('.earlier-stops');
    if (!wrap || !list) return;

    // Scroll pinning (opening only). When the user arrived from a
    // mid-journey station, that station is the first card of the main list,
    // right below the button — and the earlier stops unfold ABOVE it, so an
    // open pushes it down off the bottom of the screen. While the list opens
    // we therefore scroll in sync, keeping the station pinned where it is on
    // screen (the earlier cards then appear to stream past just above it).
    // Collapsing never scrolls — hiding behaves exactly as before. The pin
    // is rect-based (each frame we scroll by however far the card has
    // drifted from its start position), so it composes with the browser's
    // own scroll anchoring; and if the user scrolls mid-flight the pin
    // yields — their scroll intent wins.
    let pin: { el: HTMLElement; top0: number; y: number | null } | null = null;
    if (open) {
      try {
        const anchor = els.body.querySelector<HTMLElement>('.track-wrap.main .stop-item');
        const r = anchor?.getBoundingClientRect();
        if (
          anchor && r &&
          r.top < window.innerHeight && r.bottom > 0 && // only pin a station that is on screen
          typeof window.scrollTo === 'function' && typeof window.scrollY === 'number'
        ) {
          pin = { el: anchor, top0: r.top, y: null };
        }
      } catch {
        pin = null; // no scrollable window (e.g. jsdom) — nothing to pin
      }
    }
    const compensate = (): void => {
      if (!pin) return;
      const y = window.scrollY;
      if (pin.y !== null && Math.abs(y - pin.y) > 4) {
        pin = null; // the user took over the scroll — stop pinning
        return;
      }
      const d = pin.el.getBoundingClientRect().top - pin.top0;
      pin.y = Math.abs(d) < 0.5 ? y : y + d;
      if (Math.abs(d) >= 0.5) window.scrollTo(window.scrollX, pin.y);
    };

    const wasRunning = animPhase !== 'idle';
    cancelAnim();
    const token = animToken;
    animPhase = open ? 'open' : 'close';
    const reduced =
      typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    const canAnimate =
      !reduced && typeof requestAnimationFrame === 'function' && typeof cancelAnimationFrame === 'function';

    // The list must be visible to be measured; finishAnim re-hides it when
    // closing. Collapsing content leaves the tab order and the accessibility
    // tree right away (inert), not only when the motion ends.
    wrap.hidden = false;
    list.hidden = false;
    list.inert = !open;

    if (!canAnimate) {
      finishAnim(open);
      if (current) layTrack(current, curBoardIdx, null, null);
      compensate();
      return;
    }

    if (!wasRunning) {
      // Fresh start: drop any leftover styles and settle at the natural
      // (auto) height so the measurement below is exact.
      list.classList.remove('opening', 'open', 'closing');
      list.style.height = '';
      void list.offsetHeight;
      const full = list.offsetHeight;
      if (full <= 0) {
        // Nothing to measure (no layout — e.g. jsdom): toggle instantly.
        finishAnim(open);
        if (current) layTrack(current, curBoardIdx, null, null);
        compensate();
        return;
      }
      animFull = full;
    }
    const full = animFull;
    const n = list.children.length;
    list.style.setProperty('--count', String(n));
    wrap.classList.add('earlier-anim');

    // Drive the height and card transitions from their CURRENT rendered state
    // to the target. A fresh start commits its start values with a forced
    // recalc first (a transition from `auto` would never run); a reverse just
    // retargets the in-flight transitions, which the engine picks up from the
    // current interpolated values.
    if (open) {
      if (wasRunning) {
        // Reverse of a collapse: the list reopens from wherever it is and the
        // cards rise back from wherever they are.
        list.classList.remove('closing');
        list.classList.add('open');
        list.style.height = `${full}px`;
      } else {
        // Opening fresh: start fully closed with the cards displaced down one
        // --rise. The .opening frame has no transition — it only fixes the
        // value the .open transition starts from.
        list.classList.add('opening');
        list.style.height = '0px';
        void list.offsetHeight; // commit the start frame
        list.classList.remove('opening');
        list.classList.add('open');
        list.style.height = `${full}px`;
      }
    } else {
      if (wasRunning) {
        // Reverse of an opening: the list closes from wherever it is; the
        // cards sink out, bottom-first.
        list.classList.remove('open');
        list.classList.add('closing');
        list.style.height = '0px';
      } else {
        // Closing fresh: freeze at the open height (same value — no motion)
        // and commit it, then collapse; the cards sink out, bottom-first.
        list.classList.add('closing');
        list.style.height = `${full}px`;
        void list.offsetHeight;
        list.style.height = '0px';
      }
    }

    // While the geometry animates, keep the journey track glued to the rings:
    // re-lay every frame from live rects with the track's CSS transitions
    // off. The final layTrack after cleanup paints the same settled values.
    for (const w of els.body.querySelectorAll<HTMLElement>('.track-wrap')) w.classList.add('no-anim');
    const step = (): void => {
      if (token !== animToken) return;
      compensate();
      if (current) layout(current, curBoardIdx, null, null, measureLive, true);
      animRaf = requestAnimationFrame(step);
    };
    animRaf = requestAnimationFrame(step);

    // Clean up once the slowest motion has finished: the height transition
    // (3580ms) vs the last card's slide (stagger delay + 2500ms).
    const lastCard = Math.max(0, n - 1);
    const slideMs = (open ? lastCard * 130 : lastCard * 115) + 2500;
    window.setTimeout(() => {
      if (token !== animToken) return;
      if (animRaf !== 0 && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(animRaf);
      animRaf = 0;
      finishAnim(open);
      if (current) layTrack(current, curBoardIdx, null, null);
      compensate(); // last frame — settle any final drift, then let go
      pin = null;
    }, Math.max(3580, slideMs) + 100);
  }

  function render(d: ServiceDetail): void {
    // A re-render replaces the list DOM wholesale, so any in-flight disclosure
    // animation must stop (its cleanup is token-guarded and would otherwise
    // touch the fresh nodes).
    cancelAnim();
    const boardIdx = boardPointIndex(d, state.from);
    // Capture focus BEFORE the swap so keyboard and screen-reader users keep
    // their place across the 30s refresh (WCAG 2.4.3): the share button in
    // the head, or a stop row / the earlier-stops button in the body.
    const active = document.activeElement;
    const focusZone =
      active instanceof HTMLElement
        ? els.head.contains(active)
          ? 'head'
          : els.body.contains(active)
            ? 'body'
            : null
        : null;
    let bodyKey: string | null = null;
    let earlierBtnFocus = false;
    if (focusZone === 'body' && active instanceof HTMLElement) {
      if (active.closest('.earlier-btn')) earlierBtnFocus = true;
      else bodyKey = active.closest<HTMLElement>('[data-id]')?.getAttribute('data-id') ?? null;
    }
    els.head.innerHTML = headerHtml(d, boardIdx);
    const prevMain = splitMain;
    const prevEarlier = splitEarlier;
    splitMain = null;
    splitEarlier = null;
    els.body.innerHTML = d.points.length === 0 ? `<p class="board-msg">${EMPTY}</p>` : stopsHtml(d, boardIdx, state.earlierOpen);
    if (focusZone === 'head') {
      els.head.querySelector<HTMLElement>('.share-btn')?.focus();
    } else if (earlierBtnFocus) {
      els.body.querySelector<HTMLElement>('.earlier-btn')?.focus();
    } else if (bodyKey !== null) {
      const row = els.body.querySelector<HTMLElement>(`[data-id="${CSS.escape(bodyKey)}"]`);
      (row?.querySelector<HTMLElement>('a, button') ?? row)?.focus();
    }
    layTrack(d, boardIdx, prevMain, prevEarlier);
    current = d;
    curBoardIdx = boardIdx;
    const titleEl = document.getElementById('service-title');
    if (titleEl?.textContent) document.title = `${titleEl.textContent} — VIPTrains.org.uk`;
  }

  function setAsAt(epochMs: number, stale: boolean): void {
    state.asAtMs = epochMs;
    els.asOf.textContent = `As of ${fmtClock(epochMs)}`;
    els.staleNote.textContent = stale
      ? `Couldn\u2019t reach live data — showing details from ${fmtClock(epochMs)}.`
      : '';
  }

  let stopped = false;
  async function refresh(): Promise<void> {
    const { resp, notFound } = await fetchDetail();
    if (notFound) {
      // A 404 is definitive for this id — it won't recover, so stop refreshing.
      stop();
      // Keep the page's h1: the error state must not leave a headingless page.
      els.head.innerHTML = '<h1 class="service-title">Service details</h1>';
      els.body.innerHTML = `<p class="board-msg error">${NOT_FOUND}</p>`;
      els.staleNote.textContent = '';
      announceDetail(NOT_FOUND);
      return;
    }
    if (resp) {
      wasError = false;
      render(resp.detail);
      setAsAt(resp.asAt, resp.stale);
      state.prev = resp.detail;
      // First successful load: one polite confirmation with the stop count so
      // screen-reader users know the page has content (routine ticks silent),
      // carrying the live-data warning when there is one — it changes how
      // every expected time on the page reads. Later, a feed that DEGRADES
      // mid-session gets one warning on its rising edge (ADR-0002: meaningful
      // events only); a feed that recovers is simply shown, not announced.
      const notice = liveStatusNotice(resp.detail);
      if (!loadAnnounced) {
        loadAnnounced = true;
        const n = resp.detail.points.length;
        const count = n === 0 ? 'no stops' : `${n} ${n === 1 ? 'stop' : 'stops'}`;
        announceDetail(`Calling points loaded — ${count}.${notice ? ` ${notice}` : ''}`);
      } else if (notice && notice !== lastLiveNotice) {
        announceDetail(notice);
      }
      lastLiveNotice = notice;
      // Record the visit to History once (the first successful load) — never
      // on the 30s refreshes, so visitedAt reflects when the page was opened.
      // The entry anchors on the searched-from station when there is one, so
      // History shows the same time + station as the page header.
      if (!state.recorded && resp.detail.id && resp.detail.origin) {
        state.recorded = true;
        const boardIdx = boardPointIndex(resp.detail, state.from);
        const boardPoint = boardIdx > 0 ? resp.detail.points[boardIdx] : undefined;
        recordServiceVisit(resp.detail, {
          station: boardPoint?.station,
          time: boardPoint?.scheduledTime,
          crs: state.from,
        });
      }
    } else if (state.prev && state.asAtMs !== null) {
      // Worker unreachable but we have a prior detail — keep it, mark stale.
      setAsAt(state.asAtMs, true);
    } else {
      els.body.innerHTML = `<p class="board-msg error">${ERROR_MSG}</p>`;
      els.staleNote.textContent = '';
      // Rising edge only: repeat failures of the same outage stay silent.
      if (!wasError) {
        wasError = true;
        announceDetail(ERROR_MSG);
      }
    }
  }

  let timer: ReturnType<typeof setInterval> | undefined;
  function start(): void {
    stop();
    timer = setInterval(() => void refresh(), REFRESH_MS);
  }
  function stop(): void {
    stopped = true;
    if (timer !== undefined) {
      clearInterval(timer);
      timer = undefined;
    }
  }

  document.addEventListener('visibilitychange', () => {
    if (stopped) return;
    if (document.hidden) {
      if (timer !== undefined) {
        clearInterval(timer);
        timer = undefined;
      }
    } else {
      void refresh();
      start();
    }
  });

  void refresh();
  start();

  // Resolve station codes for the header and the platform links as soon as the
  // list arrives (the first render happens without them, then updates in place).
  onStationCrsReady(() => {
    // The back link may have rendered before the codes list resolved (it then
    // shows the bare CRS); refresh it with the full "Name (CRS)" label.
    els.back.innerHTML = backLinkHtml(state.from);
    if (state.prev) render(state.prev);
  });
}

// ---- Mock detail for offline dev (PUBLIC_MOCK=true) ----

function mockDetailResponse(id: string): ServiceDetailResponse {
  const today = new Date().toISOString().slice(0, 10);
  const t = (h: number, m: number) =>
    `${today}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00`;
  return {
    detail: {
      id,
      origin: 'London King\u2019s Cross',
      destination: 'Edinburgh',
      operator: 'LNER',
      coaches: 9,
      cancelled: false,
      points: [
        { station: 'London King\u2019s Cross', scheduledTime: t(10, 0), expectedTime: t(10, 0), platform: { number: '1', state: 'confirmed' }, cancelled: false },
        { station: 'Peterborough', scheduledTime: t(10, 48), expectedTime: t(10, 52), platform: { number: '3', state: 'confirmed' }, cancelled: false },
        { station: 'York', scheduledTime: t(11, 38), expectedTime: t(11, 44), platform: { number: '5', state: 'provisional' }, cancelled: false },
        { station: 'Newcastle', scheduledTime: t(12, 28), expectedTime: t(12, 35), platform: null, cancelled: false },
        { station: 'Edinburgh', scheduledTime: t(13, 30), expectedTime: t(13, 38), platform: { number: '7', state: 'confirmed' }, cancelled: false },
      ],
    },
    asAt: Date.now(),
    stale: false,
  };
}
