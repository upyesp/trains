// Client controller for a station board. Imported by StationBoard.astro.
//
// On load: fetches the live board from the Worker, renders it, and refreshes
// every 30s (paused while the tab is hidden - saves the shared RTT rate budget,
// see docs/research/rtt-api.md sec 6). Between refreshes it diffs previous vs
// current via the PURE diffBoards() (src/lib/diff) and announces ONLY meaningful
// changes to a polite aria-live region (ADR-0002): cancellation, platform change,
// or a >=5min expected-time swing. Routine churn is silent.
//
// The Worker returns stale-while-error itself (stale:true + cached board) on
// upstream failure; we only show our local "couldn't load" path when the Worker
// itself is unreachable.

import { boardRowsHtml, describeChanges, sameKey } from '../lib/board-html';
import { diffBoards } from '../lib/diff';
import { fmtClock, fmtClockSeconds, fmtTime } from '../lib/format';
import { liveStatusNoticeFor } from '../lib/live-status';
import type {
  Board,
  BoardKind,
  BoardResponse,
  LiveStatus,
  MeaningfulChange,
  Platform,
  Service,
} from '../lib/types';
import { renderKeepingFocus } from './render-focus';
import { initCombobox } from './combobox';

/** "8 departures" / "no departures" — phrasing for polite announcements. */
function countPhrase(n: number, noun: string): string {
  return n === 0 ? `no ${noun}s` : `${n} ${noun}${n === 1 ? '' : 's'}`;
}

const LOADING_ROW = '<li class="board-msg">Loading live board…</li>';
const EMPTY_ROW = '<li class="board-msg">No services in the next two hours.</li>';
const FILTERED_EMPTY_ROW =
  '<li class="board-msg">No services calling at the selected station in the next two hours.</li>';
const ERROR_ROW = '<li class="board-msg error">Couldn\u2019t load the live board. We\u2019ll keep trying.</li>';

const REFRESH_MS = 30_000;
const DEFAULT_API = 'https://trains-api.upyesp.workers.dev';

interface State {
  crs: string;
  kind: BoardKind;
  callsAt: string | null;
  apiBase: string;
  mock: boolean;
  stationName: string;
  prev: Board | null;
  asAtMs: number | null;
}

interface Elements {
  body: HTMLOListElement;
  asOf: HTMLElement;
  staleNote: HTMLElement;
  /** Live-data health note beside the stale note (ADR-0007). Optional so an
   *  older shell without it still boots the board. */
  liveNote: HTMLElement | null;
  announcer: HTMLElement;
  clock: HTMLElement;
  tablist: HTMLElement;
  tabs: HTMLButtonElement[];
  filterInput: HTMLInputElement | null;
}

// ---- Mock board for offline dev (PUBLIC_MOCK=true) ----

function mockBoardResponse(crs: string, kind: BoardKind): BoardResponse {
  const today = new Date().toISOString().slice(0, 10);
  const t = (h: number, m: number) =>
    `${today}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00`;
  const services: Service[] = [
    { id: 'M1', scheduledTime: t(10, 38), expectedTime: t(10, 38), platform: { number: '3', state: 'confirmed' }, destination: 'Leeds', origin: 'London King’s Cross', finalDestination: 'Leeds', operator: 'LNER', coaches: 9, journeyMins: 45, originDeparture: t(9, 53), cancelled: false },
    { id: 'M2', scheduledTime: t(10, 42), expectedTime: t(10, 48), platform: { number: '9', state: 'confirmed' }, destination: 'Newcastle', origin: 'London King’s Cross', finalDestination: 'Newcastle', operator: 'LNER', coaches: 9, journeyMins: 90, originDeparture: t(9, 12), cancelled: false },
    { id: 'M3', scheduledTime: t(10, 45), expectedTime: t(10, 45), platform: { number: '1', state: 'provisional' }, destination: 'Edinburgh', origin: 'London King’s Cross', finalDestination: 'Edinburgh', operator: 'LNER', coaches: 10, journeyMins: 230, originDeparture: t(7, 15), cancelled: false },
    { id: 'M4', scheduledTime: t(10, 50), expectedTime: t(10, 50), platform: null, destination: 'York', origin: 'London King’s Cross', finalDestination: 'York', operator: 'LNER', coaches: null, journeyMins: null, cancelled: true },
  ];
  return { board: { station: crs, kind, services }, asAt: Date.now(), stale: false };
}

// ---- Controller ----

export function initBoard(root: HTMLElement): void {
  const crs = root.dataset.crs;
  if (!crs) return;
  const apiBase = root.dataset.api ?? DEFAULT_API;
  const mock = root.dataset.mock === 'true';

  // "calling at" filter restored from the URL (?callsAt=CLJ) so a saved
  // favourite re-opens already filtered. The URL is written by a REAL
  // navigation (updateUrl), never replaceState, so the page is always loaded
  // with the filter already in place.
  const callsParam = new URLSearchParams(window.location.search).get('callsAt');
  const initialCallsAt =
    callsParam && /^[A-Za-z]{3}$/.test(callsParam) ? callsParam.toUpperCase() : null;
  // Active tab restored from the URL too (?dir=arrivals, ADR-0006): a refresh
  // or shared link must reopen the tab that was being viewed, not flip back
  // to the Departures default.
  const dirParam = new URLSearchParams(window.location.search).get('dir');
  const initialKind: BoardKind =
    dirParam === 'arrivals' || root.dataset.kind === 'arrivals' ? 'arrivals' : 'departures';

  const body = root.querySelector<HTMLOListElement>('#board-body');
  const asOf = document.getElementById('as-of');
  const staleNote = document.getElementById('stale-note');
  const liveNote = document.getElementById('live-note');
  const announcer = document.getElementById('announcer');
  const clock = document.getElementById('clock');
  const tablist = document.getElementById('tablist');
  const stationNameEl = document.getElementById('station-name');
  const colDest = root.querySelector<HTMLElement>('.col-dest');
  if (!body || !asOf || !staleNote || !announcer || !clock || !tablist) return;

  const tabs = Array.from(tablist.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
  const filterInput = document.getElementById('calls-input') as HTMLInputElement | null;
  const els: Elements = { body, asOf, staleNote, liveNote, announcer, clock, tablist, tabs, filterInput };
  const stationName = stationNameEl?.textContent ?? crs;

  const state: State = {
    crs,
    kind: initialKind,
    callsAt: initialCallsAt,
    apiBase,
    mock,
    stationName,
    prev: null,
    asAtMs: null,
  };

  // When a filter was restored from the URL (a reload after updateUrl's real
  // navigation), announce it once the combobox has resolved the station name
  // into the input — the reload replaced the old in-page announcement.
  let filterRestorePending = initialCallsAt !== null;
  // Announcement discipline (ADR-0002): confirm the FIRST load with a polite
  // one-shot ("Live board loaded — 8 departures."), keep routine ticks silent,
  // and announce only the RISING edge of an outage (repeats stay silent until
  // the board recovers).
  let loadAnnounced = false;
  let wasError = false;
  // The live-data notice last SHOWN (ADR-0007): a change to a new non-empty
  // notice is the rising edge of a degraded feed, announced once.
  let lastLiveNotice: string | null = null;

  function render(board: Board): void {
    // Focus-preserving + change-skipping: an identical tick leaves the DOM
    // (and everyone's reading position) untouched; a changed board restores
    // focus to the row the user was on (render-focus.ts, WCAG 2.4.3).
    renderKeepingFocus(
      els.body,
      board.services.length === 0
        ? state.callsAt
          ? FILTERED_EMPTY_ROW
          : EMPTY_ROW
        : boardRowsHtml(board.services, state.crs, true, state.kind),
    );
  }

  function setAsAt(epochMs: number, stale: boolean, live?: LiveStatus): void {
    state.asAtMs = epochMs;
    els.asOf.textContent = `As of ${fmtClock(epochMs)}`;
    els.staleNote.textContent = stale
      ? `Couldn\u2019t reach live data — showing the board from ${fmtClock(epochMs)}.`
      : '';
    // Independent of the stale note (ADR-0007): a board cached while the feed
    // was degraded is both old AND suspect, and says both. The stale note is
    // role=status (AT announces its changes itself); this one is not, so the
    // announcement discipline below is the single source of speech for it.
    if (els.liveNote) els.liveNote.textContent = liveStatusNoticeFor(live, 'this board') ?? '';
  }

  function announce(messages: string[]): void {
    // Empty tick: leave the region alone — wiping it would destroy the last
    // announcement for AT users who navigate to the region afterwards.
    if (messages.length === 0) return;
    // Clear-then-write on next frame so a repeated message re-announces.
    els.announcer.textContent = '';
    requestAnimationFrame(() => {
      els.announcer.textContent = messages.join(' ');
    });
  }

  async function fetchBoard(kind: BoardKind): Promise<BoardResponse | null> {
    if (state.mock) return mockBoardResponse(state.crs, kind);
    const params = new URLSearchParams({ kind });
    if (state.callsAt) params.set('callsAt', state.callsAt);
    const url = `${state.apiBase}/board/${encodeURIComponent(state.crs)}?${params}`;
    try {
      const res = await fetch(url, { headers: { Accept: 'application/json' } });
      if (!res.ok) return null;
      return (await res.json()) as BoardResponse;
    } catch {
      return null;
    }
  }

  async function refresh(): Promise<void> {
    const resp = await fetchBoard(state.kind);
    if (resp) {
      wasError = false;
      const messages: string[] =
        state.prev && sameKey(state.prev, resp.board)
          ? describeChanges(diffBoards(state.prev, resp.board), resp.board)
          : [];
      if (!loadAnnounced) {
        loadAnnounced = true;
        const noun = state.kind === 'arrivals' ? 'arrival' : 'departure';
        messages.unshift(
          `Live board loaded — ${countPhrase(resp.board.services.length, noun)}.`,
        );
      }
      if (resp.board.kind !== state.kind) {
        state.kind = resp.board.kind;
        syncTabUi();
        syncDirParam();
      }
      render(resp.board);
      updateBoardLabel();
      setAsAt(resp.asAt, resp.stale, resp.board.liveStatus);
      state.prev = resp.board;
      // Live-data health (ADR-0007): the FIRST load carries the warning in its
      // one-shot confirmation — it changes how every expected time on the
      // board reads. Later, a feed that DEGRADES mid-session gets one warning
      // on its rising edge (ADR-0002: meaningful events only); a feed that
      // recovers is shown, not announced; routine ticks stay silent.
      const notice = liveStatusNoticeFor(resp.board.liveStatus, 'this board');
      if (!loadAnnounced) {
        loadAnnounced = true;
        const noun = state.kind === 'arrivals' ? 'arrival' : 'departure';
        messages.unshift(
          `Live board loaded — ${countPhrase(resp.board.services.length, noun)}.${notice ? ` ${notice}` : ''}`,
        );
      } else if (notice && notice !== lastLiveNotice) {
        messages.push(notice);
      }
      lastLiveNotice = notice;
      announce(messages);
      if (filterRestorePending && state.callsAt) {
        const fname = els.filterInput?.value.trim();
        if (fname) {
          filterRestorePending = false;
          const noun = state.kind === 'arrivals' ? 'Arrivals' : 'Departures';
          announce([`${noun} filtered to services calling at ${fname}.`]);
        }
      }
    } else if (state.prev && state.asAtMs !== null) {
      // Worker unreachable but we have a prior board - keep it, mark stale.
      // The health note stays with it: the board still describes that feed.
      setAsAt(state.asAtMs, true, state.prev.liveStatus);
    } else {
      renderKeepingFocus(els.body, ERROR_ROW);
      els.staleNote.textContent = '';
      if (els.liveNote) els.liveNote.textContent = '';
      lastLiveNotice = null;
      if (!wasError) {
        wasError = true;
        announce(["Couldn't load the live board — we'll keep trying."]);
      }
    }
  }

  function updateBoardLabel(): void {
    // The <ol>'s accessible name frames the whole board for screen readers,
    // including the active "calling at" filter so AT users know it is applied.
    const verb = state.kind === 'arrivals' ? 'arrivals at' : 'departures from';
    let label = `Live ${verb} ${state.stationName}`;
    const fname = els.filterInput?.value.trim();
    if (state.callsAt && fname) label += ` calling at ${fname}`;
    els.body.setAttribute('aria-label', label);
  }

  function syncTabUi(): void {
    for (const t of els.tabs) {
      const on = (t.dataset.kind ?? 'departures') === state.kind;
      t.setAttribute('aria-selected', on ? 'true' : 'false');
      t.tabIndex = on ? 0 : -1;
    }
    // The tabpanel's accessible name must follow the ACTIVE tab, not the
    // tab that happens to be first in the markup.
    const activeTab = els.tabs.find((t) => t.dataset.kind === state.kind) ?? els.tabs[0];
    if (activeTab) root.setAttribute('aria-labelledby', activeTab.id);
    // ADR-0006: the column over the headline station says what the column
    // holds — "Destination" on departures, "From" on arrivals.
    if (colDest) colDest.textContent = state.kind === 'arrivals' ? 'From' : 'Destination';
    updateBoardLabel();
  }

  /** Keep ?dir= in the URL in step with the active tab (ADR-0006): arrivals
   *  sets it, departures (the default) removes it for a clean URL. This is a
   *  replaceState, not a navigation — the fetch already refreshed the rows. */
  function syncDirParam(): void {
    const url = new URL(window.location.href);
    if (state.kind === 'arrivals') url.searchParams.set('dir', 'arrivals');
    else url.searchParams.delete('dir');
    history.replaceState(null, '', url.toString());
  }

  function setupTabs(): void {
    for (const t of els.tabs) {
      t.addEventListener('click', () => {
        const k = t.dataset.kind;
        if (k !== 'departures' && k !== 'arrivals') return;
        if (k === state.kind) return;
        state.kind = k;
        state.prev = null; // don't diff across kinds
        syncTabUi();
        syncDirParam();
        void refresh();
      });
    }
    els.tablist.addEventListener('keydown', (e) => {
      const current = els.tabs.indexOf(document.activeElement as HTMLButtonElement);
      const focusAt = (i: number) => {
        const el = els.tabs[i];
        if (el) el.focus();
      };
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        if (current >= 0 && current < els.tabs.length - 1) focusAt(current + 1);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        if (current > 0) focusAt(current - 1);
      } else if (e.key === 'Home') {
        e.preventDefault();
        els.tabs[0]?.focus();
      } else if (e.key === 'End') {
        e.preventDefault();
        els.tabs[els.tabs.length - 1]?.focus();
      }
    });
  }

  function setupFilter(): void {
    const filterCombo = document.getElementById('combo-filter');
    if (!(filterCombo instanceof HTMLElement)) return;
    initCombobox(filterCombo, {
      selectable: true,
      initialCrs: state.callsAt,
      onChoose: (station) => {
        state.callsAt = station.crs;
        // updateUrl() navigates; the reloaded page restores the filter from
        // the URL and announces it (filterRestorePending).
        updateUrl();
      },
      onClear: () => {
        state.callsAt = null;
        updateUrl();
      },
    });
  }

  function updateUrl(): void {
    const url = new URL(window.location.href);
    if (state.callsAt) url.searchParams.set('callsAt', state.callsAt);
    else url.searchParams.delete('callsAt');
    // A REAL navigation, not replaceState: Android Chrome's "Add to home
    // screen" saves the URL the page was LOADED with, so a same-document
    // replaceState change would be lost on the saved icon (the browser's
    // share option, which reads the live address bar, would keep it — the
    // exact mismatch reported). The page restores the filter from ?callsAt=
    // on load, so a reload is cheap and the filter survives everywhere.
    window.location.assign(url.toString());
  }

  function setupClock(): void {
    // Ticks on the UK wall clock (not the viewer's device zone) so the header
    // clock reads the same time as the board's UK timetable rows everywhere
    // in the world.
    const tick = () => {
      els.clock.textContent = fmtClockSeconds(Date.now());
    };
    tick();
    window.setInterval(tick, 1000);
  }

  let timer: ReturnType<typeof setInterval> | undefined;
  function start(): void {
    stop();
    timer = window.setInterval(() => void refresh(), REFRESH_MS);
  }
  function stop(): void {
    if (timer !== undefined) {
      clearInterval(timer);
      timer = undefined;
    }
  }

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stop();
    else {
      void refresh();
      start();
    }
  });

  // boot
  setupTabs();
  setupFilter();
  syncTabUi();
  setupClock();
  els.body.innerHTML = LOADING_ROW;
  void refresh();
  start();
}
