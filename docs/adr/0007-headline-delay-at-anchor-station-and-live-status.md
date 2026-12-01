# Calling-points page: headline delay measured at the anchor station; live-data health surfaced

The calling-points page carries one headline delay chip in its header. Until
now it always measured lateness on arrival at the **destination** (the run's
last stop), whoever opened the page and from where. The page is anchored on
the station the user searched from (`?from=<CRS>`, ADR-0006 §3), so a reader
who opened it from a mid-run station's board saw a number measured somewhere
else. Separately, RTT's own report of its live-data health was received and
discarded. This ADR pins both.

## Context

On 2026-12-01 that mismatch made the page actively misleading. GWR service
`W34788` (London Paddington → Paignton) was held outside Reading. The reader
opened the page from Westbury's board (`from=WSB`):

- National Rail (Darwin): Westbury departure estimated 11:24 — **36 min late**,
  "a problem currently under investigation". The reader, on the train,
  confirmed this matched reality.
- viptrains: chip **"+4 min"** (Paignton forecast 12:43); the Westbury card
  read "Expected 10:57" (+9).

Two separate causes:

1. **Measurement point.** The chip reported the destination's lateness. A
   destination forecast shrinks with every minute of recovery the forecaster
   assumes along the run, so the one number the reader saw was the one that
   had recovered most. The Westbury board row they had just clicked showed
   +9 — the chip disagreed even with our own page.
2. **Upstream data.** RTT's `realtimeForecast` stayed frozen at its
   pre-incident value (10:57) for 15+ minutes while Darwin carried the
   incident re-forecast. The investigation (docs/research/rtt-api.md §7)
   showed the Worker cache fresh, the mapper a faithful pass-through, and the
   spec ruling out `realtimeEstimate` on the free tier (an enterprise-only
   entitlement) — so the stale value arrived in `realtimeForecast` itself.
   Nothing in RTT's response flags a stale-but-confident forecast
   (`realtimeNoReport: false`). This ADR cannot fix cause 2; it makes the
   *detectable* forms of it visible.

## Decision

1. **The chip measures lateness at the page's anchor.**
   - Opened from a mid-run station (`from=<CRS>` matching a calling point,
     board index > 0): lateness **at that station** — the figure the station's
     own board shows and the one that reader boards by. Once the train has
     left, the recorded departure is the figure (a fact, not a forecast).
   - Opened from the origin (no `from`, or one that matches nothing): lateness
     on **arrival at the destination**, as before — the origin's own departure
     lateness is 0 until the train leaves and mere history afterwards.
   - A cancelled boarding stop falls back to the destination; a cancelled
     service still shows "Cancelled"; on time or early → no chip.
   - The chip names its station: "+36 min at Westbury", "+4 min at Paignton".
     The number is only honest once the reader knows where it is measured.
   - `delayMinutesAt` judges on the same element as the stop's displayed
     timetable time: recorded departure (once gone) → recorded arrival (at the
     platform, or the destination, which only arrives) → forecast.
2. **Live-data health is carried in the DTO and shown.** RTT sends
   `systemStatus` — a top-level sibling of `service`, on every response — with
   `rttCore` (`OK | REALTIME_DEGRADED | SCHEDULE_ONLY`) and
   `realtimeNetworkRail` (`OK | REALTIME_DATA_LIMITED | REALTIME_DATA_NONE`).
   The mapper carries it as `ServiceDetail.liveStatus` (`core`, `networkRail`;
   absent when RTT sends none, which the spec defaults to OK). The header
   shows one sentence under the Status line when either side is impaired:
   "No live data for this service — showing scheduled times only." for
   schedule-only; "Live data is degraded / unavailable / limited — expected
   times may be unreliable." otherwise — the service's own state first. An
   unknown future value maps to the mildest impaired state, never to ok: an
   unrecognised health signal must still raise the notice, not hide it.
3. **RTT's own lateness figure is carried.** `realtimeAdvertisedLateness` →
   `CallingPoint.latenessMins`, from the displayed element, only when present.
   Per spec it is null without an actual, so it describes recorded times,
   never forecasts — a cross-check on our own arithmetic at reported stops,
   not a second forecast.
4. **Announcements (ADR-0002 discipline).** The first-load confirmation
   carries the warning when present. A feed that degrades mid-session gets one
   polite warning on its rising edge; a feed that recovers is shown, not
   announced. Routine 30 s refreshes stay silent.

## Consequences

- A reader from a mid-run station now sees the same lateness as the board row
  they clicked; a reader from the origin sees the destination arrival
  lateness, now labelled with its station.
- The chip no longer summarises the destination for mid-run readers; that
  figure remains on the destination's stop card, as it always did.
- `statusChip` (service-client) and the shared `liveStatusNoticeFor`
  (`src/lib/live-status.ts`) are exported pure builders under test;
  `statusChip` takes the board index.
- The 2026-12-01 failure mode — a confident stale forecast with healthy
  flags — remains undetectable from RTT's response alone. The report to RTT
  is the remedy for that, and the research doc records the evidence. A second
  source (Darwin) would be the structural fix and is out of scope (ADR-0001
  chose RTT).
- The board page consumes `systemStatus` too — see the amendment below.

## Amendment (2026-12-01): the board page

Shipped the same day, once the Worker deploy confirmed RTT sends
`systemStatus` on the location (board) response exactly as on the service
response. The decision above extends to the board unchanged in substance:

- `Board.liveStatus` is mapped from the location response's `systemStatus`
  (same fail-safe mapping) and is cached with the board it describes, so a
  board served stale-while-error carries the health of the moment it was
  fetched — which is the honest thing to say about it.
- The board's as-of line gains a note **beside** the stale note, not inside
  it. The stale note is `role="status"` — AT announces its changes by
  itself — so a notice placed there would be spoken twice, once by the region
  and once in the first-load confirmation. The two notes are independent: a
  board cached while the feed was degraded is both old and suspect, and says
  both.
- The sentence is the shared builder's with the board as its subject: "No
  live data for this board — showing scheduled times only." / "Live data is
  degraded / unavailable / limited — expected times may be unreliable."
- Announcement discipline is the service page's: the first-load confirmation
  carries the notice; a mid-session degradation is announced once, on its
  rising edge, and re-arms after a recovery; routine ticks are silent.
- The sentence builder moved from the service client to
  `src/lib/live-status.ts` (pure core), so both pages read the same.
