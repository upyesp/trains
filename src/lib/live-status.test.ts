import { describe, expect, it } from 'vitest';
import { liveStatusNoticeFor } from './live-status';
import type { LiveStatus } from './types';

describe('liveStatusNoticeFor (ADR-0007)', () => {
  const healthy: LiveStatus = { core: 'ok', networkRail: 'ok' };

  it('is silent for a healthy or unreported feed', () => {
    expect(liveStatusNoticeFor(undefined, 'this board')).toBeNull();
    expect(liveStatusNoticeFor(null, 'this service')).toBeNull();
    expect(liveStatusNoticeFor(healthy, 'this board')).toBeNull();
  });

  it('explains each impaired state, the response\u2019s own state first', () => {
    expect(liveStatusNoticeFor({ core: 'schedule-only', networkRail: 'none' }, 'this service')).toBe(
      'No live data for this service — showing scheduled times only.',
    );
    expect(liveStatusNoticeFor({ core: 'degraded', networkRail: 'none' }, 'this service')).toBe(
      'Live data is degraded — expected times may be unreliable.',
    );
    expect(liveStatusNoticeFor({ core: 'ok', networkRail: 'none' }, 'this board')).toBe(
      'Live data is unavailable — expected times may be unreliable.',
    );
    expect(liveStatusNoticeFor({ core: 'ok', networkRail: 'limited' }, 'this board')).toBe(
      'Live data is limited — expected times may be unreliable.',
    );
  });

  it('names the page\u2019s content only in the schedule-only sentence', () => {
    expect(liveStatusNoticeFor({ core: 'schedule-only', networkRail: 'ok' }, 'this board')).toBe(
      'No live data for this board — showing scheduled times only.',
    );
    // The other sentences are about the national feed, not the page.
    expect(liveStatusNoticeFor({ core: 'degraded', networkRail: 'ok' }, 'this board')).toBe(
      liveStatusNoticeFor({ core: 'degraded', networkRail: 'ok' }, 'this service'),
    );
  });
});
