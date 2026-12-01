// @vitest-environment jsdom
// Board page, live-data health note (ADR-0007 amendment): what the as-of line
// shows and what is announced, under the ADR-0002 discipline.

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { initBoard } from './board-client';
import type { BoardResponse, LiveStatus, Service } from '../lib/types';

/** 2026-08-20 HH:MM UTC, sliced verbatim style like the app's naive ISO. */
const ISO = (h: number, m: number) => new Date(Date.UTC(2026, 7, 20, h, m)).toISOString();

function svc(id: string, h: number): Service {
  return {
    id,
    scheduledTime: ISO(h, 0),
    expectedTime: ISO(h, 0),
    platform: null,
    destination: 'Reading',
    origin: 'London Paddington',
    finalDestination: 'Reading',
    operator: 'GWR',
    coaches: null,
    journeyMins: null,
    cancelled: false,
  };
}

function response(liveStatus?: LiveStatus): BoardResponse {
  return {
    board: {
      station: 'PAD',
      kind: 'departures',
      services: [svc('L1', 10), svc('L2', 11)],
      ...(liveStatus ? { liveStatus } : {}),
    },
    asAt: Date.UTC(2026, 7, 20, 9, 30),
    stale: false,
  };
}

const DEGRADED: LiveStatus = { core: 'degraded', networkRail: 'ok' };
const SCHEDULE_ONLY: LiveStatus = { core: 'schedule-only', networkRail: 'ok' };
const NOTICE = 'Live data is degraded — expected times may be unreliable.';
const SCHEDULE_NOTICE = 'No live data for this board — showing scheduled times only.';
const LOADED = 'Live board loaded — 2 departures.';

/** The board's shell, as StationBoard.astro renders it (minus the combobox). */
function mount(): HTMLElement {
  document.body.innerHTML = `
    <section id="board" data-crs="PAD" data-api="https://example.test">
      <p class="as-of"><span id="as-of"></span><span class="stale" id="stale-note" role="status"></span><span class="notice" id="live-note"></span></p>
      <ol id="board-body"></ol>
      <div id="tablist">
        <button role="tab" id="tab-dep" data-kind="departures"></button>
        <button role="tab" id="tab-arr" data-kind="arrivals"></button>
      </div>
    </section>
    <div id="announcer" aria-live="polite"></div>
    <div id="clock"></div>`;
  const root = document.getElementById('board');
  if (!(root instanceof HTMLElement)) throw new Error('missing root');
  return root;
}

const tick = () => new Promise<void>((r) => setTimeout(r, 30));
const liveNote = () => document.getElementById('live-note')?.textContent ?? '';
const announcer = () => document.getElementById('announcer')?.textContent ?? '';
const staleNote = () => document.getElementById('stale-note')?.textContent ?? '';

describe('initBoard live-data health (ADR-0007)', () => {
  // ONE controller for the whole file: jsdom shares a document across tests,
  // and every initBoard() adds a document-level visibilitychange listener, so a
  // second mount would have its refreshes answered from this queue too. The
  // tests below are therefore phases of a single session, in order.
  const replies: Array<BoardResponse | null> = [];
  let rafCalls = 0;

  /** One 30s refresh, driven the way a returning tab drives it; `null` = the
   *  Worker itself is unreachable. */
  async function refresh(reply: BoardResponse | null): Promise<void> {
    replies.push(reply);
    document.dispatchEvent(new Event('visibilitychange'));
    await tick();
  }

  beforeAll(async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        const next = replies.shift();
        return next
          ? ({ ok: true, json: async () => next } as unknown as Response)
          : ({ ok: false } as unknown as Response);
      }),
    );
    // announce() defers through rAF; run it on the next macrotask and count
    // the calls — a call IS an announcement (empty ticks never reach rAF).
    vi.stubGlobal('requestAnimationFrame', (cb: (t: number) => void) => {
      rafCalls += 1;
      return setTimeout(() => cb(Date.now()), 0) as unknown as number;
    });
    history.pushState({}, '', '/stations/PAD');
    replies.push(response());
    initBoard(mount());
    await tick();
  });
  afterAll(() => {
    vi.unstubAllGlobals();
    document.body.innerHTML = '';
  });

  it('healthy feed: no note, and the plain first-load confirmation', () => {
    expect(liveNote()).toBe('');
    expect(staleNote()).toBe('');
    expect(announcer()).toBe(LOADED);
    expect(rafCalls).toBe(1);
  });

  it('degrades mid-session: the note shows and is announced once, on its rising edge', async () => {
    await refresh(response(DEGRADED));
    expect(liveNote()).toBe(NOTICE);
    expect(announcer()).toBe(NOTICE);
    expect(rafCalls).toBe(2);
  });

  it('routine ticks while degraded stay silent', async () => {
    await refresh(response(DEGRADED));
    expect(liveNote()).toBe(NOTICE);
    expect(rafCalls).toBe(2);
  });

  it('recovery is shown, not announced', async () => {
    await refresh(response());
    expect(liveNote()).toBe('');
    expect(announcer()).toBe(NOTICE); // the last thing said, untouched
    expect(rafCalls).toBe(2);
  });

  it('a schedule-only feed names the board', async () => {
    await refresh(response(SCHEDULE_ONLY));
    expect(liveNote()).toBe(SCHEDULE_NOTICE);
    expect(announcer()).toBe(SCHEDULE_NOTICE);
    expect(rafCalls).toBe(3);
  });

  it('a feed that degrades again after recovering is announced again', async () => {
    await refresh(response()); // recovered: silent
    expect(rafCalls).toBe(3);
    await refresh(response(DEGRADED));
    expect(liveNote()).toBe(NOTICE);
    expect(announcer()).toBe(NOTICE);
    expect(rafCalls).toBe(4);
  });

  it('Worker unreachable with a prior board: marked stale, the health note stays with the board it describes, nothing new is said', async () => {
    await refresh(null);
    expect(staleNote()).toMatch(/^Couldn\u2019t reach live data — showing the board from/);
    expect(liveNote()).toBe(NOTICE);
    expect(rafCalls).toBe(4);
  });
});
