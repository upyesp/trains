import type { Board, BoardKind, CallingPoint, LiveStatus, Platform, Service, ServiceDetail } from './types';
import type {
  RTTLocationDisplayAs,
  RTTLocationPair,
  RTTLocationResponse,
  RTTPlannedActual,
  RTTService,
  RTTServiceDetailResponse,
  RTTServiceLocationItem,
  RTTSystemStatus,
  RTTTemporalData,
} from './rtt';

/**
 * Map an RTT `/gb-nr/location` response to our `Board`. Pure; no IO.
 *
 * Direction (departures/arrivals) is a *presentation* choice — RTT returns every
 * service at the location with both arrival and departure times (see
 * docs/research/rtt-api.md §4). A service appears on the board iff it has an
 * advertised time in that direction, so through-services (PASS) and services
 * that only start/terminate here drop out of the board they don't belong on.
 * Cancellations are kept (the UI demotes them).
 */
export function mapLocationLineUp(
  response: RTTLocationResponse,
  station: string,
  kind: BoardKind,
): Board {
  const services = (response.services ?? [])
    .map((s) => mapService(s, kind))
    .filter((s): s is Service => s !== null)
    .sort((a, b) => Date.parse(a.scheduledTime) - Date.parse(b.scheduledTime));

  // RTT's pipeline health rides on this response exactly as on the service
  // response (ADR-0007): a top-level sibling of `services`, carried when sent.
  return { station, kind, services, ...liveStatusFrom(response.systemStatus) };
}

function mapService(service: RTTService, kind: BoardKind): Service | null {
  const temporal =
    kind === 'departures' ? service.temporalData.departure : service.temporalData.arrival;

  // No advertised time in this direction -> not a public stop here (e.g. a
  // through-service on departures, or an originating service on arrivals).
  if (!temporal?.scheduleAdvertised) return null;

  const scheduledTime = temporal.scheduleAdvertised;
  // Expected = live forecast, else RTT estimate (entitlement-gated), else schedule ("on time").
  const expectedTime = temporal.realtimeForecast ?? temporal.realtimeEstimate ?? scheduledTime;

  return {
    id: service.scheduleMetadata.uniqueIdentity,
    scheduledTime,
    expectedTime,
    // Recorded actual (once the train has passed and TRUST reported it) and the
    // "no live report" flag ride on the same element as the times, so the pair
    // stays direction-consistent. Only present when RTT supplies them.
    ...(temporal.realtimeActual ? { actualTime: temporal.realtimeActual } : {}),
    ...(temporal.realtimeNoReport === true ? { noReport: true } : {}),
    platform: platformFrom(service.locationMetadata?.platform, service.temporalData?.status === 'AT_PLATFORM'),
    destination: otherEnd(service, kind),
    origin: endpointStart(service.origin),
    finalDestination: endpointName(service.destination),
    operator: service.scheduleMetadata.operator.name,
    coaches: coachesFrom(service.locationMetadata?.numberOfVehicles),
    journeyMins: journeyMinutes(service),
    ...withJourneyFromHere(journeyFromHereMins(service, kind, scheduledTime)),
    // ADR-0006: arrivals carry the train's planned start time at its origin
    // ("This is the 13:50 from …"). Departures never need it.
    ...(kind === 'arrivals' && service.origin?.[0]?.temporalData?.scheduleAdvertised
      ? { originDeparture: service.origin[0].temporalData.scheduleAdvertised }
      : {}),
    cancelled: service.temporalData.displayAs === 'CANCELLED',
  };
}

/** Spread-in only when the from-this-station duration exists, so absent and
 *  unknown both stay absent from the Service (and TS sees a clean number). */
function withJourneyFromHere(mins: number | null): { journeyFromHereMins: number } | Record<string, never> {
  return mins != null ? { journeyFromHereMins: mins } : {};
}

/** Scheduled full origin→destination duration in minutes, from the board's
 *  origin/destination endpoint times (LocationPair.temporalData.scheduleAdvertised).
 *  Null when RTT doesn't carry those times or they are out of order. */
function journeyMinutes(service: RTTService): number | null {
  const originTime = service.origin?.[0]?.temporalData?.scheduleAdvertised;
  const dest = service.destination?.[service.destination.length - 1];
  const destTime = dest?.temporalData?.scheduleAdvertised;
  if (!originTime || !destTime) return null;
  const ms = Date.parse(destTime) - Date.parse(originTime);
  return Number.isFinite(ms) && ms > 0 ? Math.round(ms / 60_000) : null;
}

/** Scheduled duration from the BOARD station to the destination, in minutes —
 *  the row's own advertised time (`here`) to the destination endpoint's — for
 *  DEPARTURES whose origin is not the board station (through services): a
 *  Reading→Weymouth through train on Waterloo departures means
 *  Waterloo→Weymouth to Waterloo users, not the Reading→Weymouth full run.
 *  When the train STARTS here (origin time equals this station's time) the
 *  answer would equal journeyMinutes and duplicate the line under the
 *  station name, so it is omitted (null). Arrivals never carry it. */
function journeyFromHereMins(service: RTTService, kind: BoardKind, here: string): number | null {
  if (kind !== 'departures') return null;
  const originTime = service.origin?.[0]?.temporalData?.scheduleAdvertised;
  if (!here || originTime === here) return null;
  const dest = service.destination?.[service.destination.length - 1];
  const destTime = dest?.temporalData?.scheduleAdvertised;
  if (!destTime) return null;
  const ms = Date.parse(destTime) - Date.parse(here);
  return Number.isFinite(ms) && ms > 0 ? Math.round(ms / 60_000) : null;
}

/** At-platform (train stopped here now) > confirmed (`actual` set) > provisional
 *  (only `planned`). The at-platform flag comes from the location's live RTT
 *  status and overrides the rest — if the train is there, the platform is known. */
function platformFrom(platform: RTTPlannedActual | undefined, atPlatform = false): Platform | null {
  if (!platform) return null;
  const number = platform.actual ?? platform.planned;
  if (!number) return null;
  if (atPlatform) return { number, state: 'at-platform' };
  if (platform.actual) return { number, state: 'confirmed' };
  return { number, state: 'provisional' };
}

/** Passenger-vehicle (coach) count. Absent or <=0 means unknown -> null. */
function coachesFrom(n: number | undefined): number | null {
  return n && n > 0 ? n : null;
}

/** Departures show the final destination; arrivals show the origin (the "other end"). */
function otherEnd(service: RTTService, kind: BoardKind): string {
  const pairs = kind === 'departures' ? service.destination : service.origin;
  const end = pairs[pairs.length - 1];
  return end?.location.description ?? '';
}

/** displayAs values that are advertised public stops (shown on the detail page). */
const PUBLIC_STOPS: ReadonlySet<RTTLocationDisplayAs> = new Set([
  'CALL',
  'STARTS',
  'TERMINATES',
  'CANCELLED',
]);

/** A stop counts if it has an advertised public `displayAs`. PASS (through, no
 * call), DIVERTED, and a missing value are not advertised stops. */
function isPublicStop(item: RTTServiceLocationItem): boolean {
  const d = item.temporalData?.displayAs;
  return d != null && PUBLIC_STOPS.has(d);
}

/** Pick the temporal element to show for a stop: departure (most stops — the
 *  time other boards show), else arrival (the terminus only arrives), else pass
 *  (defensive). Both scheduled and expected times are read from the SAME element
 *  so the pair is direction-consistent (a departure delay against a departure
 *  time, not a mismatched arrival time). */
function temporalFor(item: RTTServiceLocationItem): RTTTemporalData | undefined {
  return item.temporalData?.departure ?? item.temporalData?.arrival ?? item.temporalData?.pass;
}

function callingPointFrom(item: RTTServiceLocationItem): CallingPoint {
  const t = temporalFor(item);
  const scheduledTime = t?.scheduleAdvertised ?? '';
  const expectedTime = t
    ? (t.realtimeForecast ?? t.realtimeEstimate ?? scheduledTime)
    : scheduledTime;
  // The actuals stay element-typed: actualArrival from the arrival element,
  // actualDeparture (and its timetable time) from the departure element. A
  // "Departed" time must be the departure, never the arrival.
  const arrival = item.temporalData?.arrival;
  const departure = item.temporalData?.departure;
  // RTT's own lateness figure (minutes) for the displayed element; null/absent
  // until there is an actual to measure, so it is carried only when present.
  const lateness = t?.realtimeAdvertisedLateness;
  return {
    station: item.location?.description ?? '',
    scheduledTime,
    expectedTime,
    ...(arrival?.realtimeActual ? { actualArrival: arrival.realtimeActual } : {}),
    ...(departure?.realtimeActual ? { actualDeparture: departure.realtimeActual } : {}),
    ...(departure?.scheduleAdvertised ? { scheduledDeparture: departure.scheduleAdvertised } : {}),
    // The no-report flag comes from the same element as the times (arrival
    // where advertised, else departure, else pass).
    ...(t?.realtimeNoReport === true ? { noReport: true } : {}),
    ...(typeof lateness === 'number' ? { latenessMins: lateness } : {}),
    platform: platformFrom(item.locationMetadata?.platform, item.temporalData?.status === 'AT_PLATFORM'),
    cancelled: item.temporalData?.displayAs === 'CANCELLED',
  };
}

/** The "other end" name from an origin/destination pair array (RTT may list
 * several; the last is the advertised end). */
function endpointName(pairs: RTTLocationPair[] | undefined): string {
  return pairs?.[pairs.length - 1]?.location.description ?? '';
}

/** The first entry of a pair array — the train's true starting point. */
function endpointStart(pairs: RTTLocationPair[] | undefined): string {
  return pairs?.[0]?.location.description ?? '';
}

// RTT `systemStatus` values -> our vocabulary. A value RTT adds later that we
// don't know maps to the MILDEST impaired state, never to 'ok': an unrecognised
// health signal must still raise the notice, not hide it.
const CORE_STATE: Record<NonNullable<RTTSystemStatus['rttCore']>, LiveStatus['core']> = {
  OK: 'ok',
  REALTIME_DEGRADED: 'degraded',
  SCHEDULE_ONLY: 'schedule-only',
};
const FEED_STATE: Record<NonNullable<RTTSystemStatus['realtimeNetworkRail']>, LiveStatus['networkRail']> = {
  OK: 'ok',
  REALTIME_DATA_LIMITED: 'limited',
  REALTIME_DATA_NONE: 'none',
};

/** RTT's pipeline health (`systemStatus`, a top-level sibling of `services` /
 *  `service`) -> our `liveStatus`. Each side defaults to OK when RTT omits it
 *  (the spec's default); the whole field is absent when RTT sends no status. */
function liveStatusFrom(status: RTTSystemStatus | undefined): { liveStatus: LiveStatus } | Record<string, never> {
  if (!status) return {};
  const core = status.rttCore ? (CORE_STATE[status.rttCore] ?? 'degraded') : 'ok';
  const networkRail = status.realtimeNetworkRail
    ? (FEED_STATE[status.realtimeNetworkRail] ?? 'limited')
    : 'ok';
  return { liveStatus: { core, networkRail } };
}

/**
 * Map an RTT `/gb-nr/service` response to our `ServiceDetail`. Pure; no IO.
 *
 * Only advertised public stops are kept (CALL/STARTS/TERMINATES/CANCELLED);
 * through-services (PASS) and diversions drop out. Each stop's time prefers the
 * advertised departure (the time other boards show), falling back to the
 * arrival at the terminus so the run's last stop still has a time. The
 * `serviceId` is the id the request was opened with (the Worker knows it); it
 * is echoed back as `detail.id`.
 */
export function mapServiceDetail(
  response: RTTServiceDetailResponse,
  serviceId: string,
): ServiceDetail {
  const svc = response.service;
  const items = (svc?.locations ?? []).filter(isPublicStop);
  const points = items.map(callingPointFrom);

  // numberOfVehicles is a service-wide property repeated on each location; take
  // it from the first location that actually carries a positive count.
  const coachesItem = items.find(
    (i) => coachesFrom(i.locationMetadata?.numberOfVehicles) !== null,
  );

  return {
    id: serviceId,
    origin: endpointName(svc?.origin) || points[0]?.station || '',
    destination: endpointName(svc?.destination) || points[points.length - 1]?.station || '',
    operator: svc?.scheduleMetadata.operator.name ?? '',
    coaches: coachesFrom(coachesItem?.locationMetadata?.numberOfVehicles),
    cancelled: points.some((p) => p.cancelled),
    points,
    ...liveStatusFrom(response.systemStatus),
  };
}
