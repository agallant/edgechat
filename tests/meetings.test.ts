import { describe, expect, it } from 'vitest';
import { detectDate } from '../src/onebox/datetime';
import { detectMeeting, findOverlap, meetingRange } from '../src/onebox/meetings';
import { DEFAULT_TOOLS, route, runTool } from '../src/onebox/router';

const now = new Date('2026-12-09T00:00:00Z');

describe('detecting', () => {
  it.each([
    ['meeting time for london, new york and tokyo', ['london', 'new york', 'tokyo'], 540, 1020],
    ['best meeting time between berlin and sydney', ['berlin', 'sydney'], 540, 1020],
    ['when can london and chicago meet', ['london', 'chicago'], 540, 1020],
    ['working hours overlap between 8am-6pm paris and chicago', ['paris', 'chicago'], 480, 1080],
    ['overlap between 10 to 4pm denver & london', ['denver', 'london'], 600, 960],
    ['overlap between 1pm-5pm rome and lima', ['rome', 'lima'], 780, 1020],
    ['meeting time for zürich and são paulo', ['zürich', 'são paulo'], 540, 1020],
    ['overlap between 9-24:00 london and paris', ['london', 'paris'], 540, 1440],
  ])('%s', (q, places, start, end) => {
    expect(detectMeeting(q)).toEqual({ kind: 'meeting', places, start, end });
  });

  it('needs at least two places', () => {
    expect(detectMeeting('meeting time for london')).toBeNull();
    expect(detectMeeting('when can we meet')).toBeNull();
    expect(detectMeeting('overlap between 24:01-24:59 london and paris')).toBeNull();
    expect(detectMeeting('overlap between 9-24:30 london and paris')).toBeNull();
    expect(detectDate('when can london and tokyo meet?', now)).toMatchObject({ kind: 'meeting' });
  });
});

describe('overlaps', () => {
  it('finds the shared hours', () => {
    const { slots } = findOverlap(['Europe/London', 'America/New_York'], 540, 1020, now);
    expect(slots.map((s) => [s.from.toISOString(), s.to.toISOString()])).toEqual([['2026-12-09T14:00:00.000Z', '2026-12-09T17:00:00.000Z']]);
  });

  it('starts from the next quarter-hour', () => {
    // At 14:14Z the shared hours have begun: offer what's left, not time already gone.
    const { slots } = findOverlap(['Europe/London', 'America/New_York'], 540, 1020, new Date('2026-12-09T14:14:00Z'));
    expect(slots[0]?.from.toISOString()).toBe('2026-12-09T14:15:00.000Z');
    expect(slots[0]?.to.toISOString()).toBe('2026-12-09T17:00:00.000Z');
  });

  it('only counts steps wholly inside everyone\'s hours', () => {
    // 9:00–9:05 in London and UTC: no 15-minute step fits, so there's no overlap to report.
    expect(findOverlap(['Europe/London', 'UTC'], 540, 545, now).slots).toEqual([]);
  });

  it('suggests the least awkward hour when there is none', () => {
    const { slots, nearest } = findOverlap(['Europe/London', 'Asia/Tokyo'], 540, 1020, now);
    expect(slots).toEqual([]);
    // 8–9 am in London is 5–6 pm in Tokyo: an hour out for each, not 75 minutes for one.
    expect([nearest?.from.toISOString(), nearest?.to.toISOString()]).toEqual(['2026-12-09T08:00:00.000Z', '2026-12-09T09:00:00.000Z']);
  });

  it('dates each place\'s times', () => {
    const day = (zone: string, d: string) =>
      new Intl.DateTimeFormat(undefined, { timeZone: zone, weekday: 'short', month: 'short', day: 'numeric' }).format(new Date(d));
    const from = new Date('2026-12-09T00:00:00Z');
    const to = new Date('2026-12-09T01:00:00Z');
    // The same hour is December 8 in Los Angeles and December 9 in Tokyo.
    expect(meetingRange('America/Los_Angeles', from, to).startsWith(`${day('America/Los_Angeles', '2026-12-08T12:00:00Z')}, `)).toBe(true);
    expect(meetingRange('Asia/Tokyo', from, to).startsWith(`${day('Asia/Tokyo', '2026-12-09T12:00:00Z')}, `)).toBe(true);
  });

  it('answers', async () => {
    const r = route('meeting time for london and new york', DEFAULT_TOOLS, now);
    if (r?.tool !== 'datetime') throw new Error('expected datetime');
    const a = await runTool(r, now);
    expect(a.card?.headline).toBe('3 h overlap');
    // Built with the device's own locale, as the app does, so this holds on any host.
    const time = (zone: string, d: string) =>
      new Intl.DateTimeFormat(undefined, { timeZone: zone, hour: 'numeric', minute: '2-digit' }).format(new Date(d));
    const [london, newYork] = a.card?.rows ?? [];
    expect(london?.label).toBe('London');
    expect(london?.value.endsWith(`${time('Europe/London', '2026-12-09T14:00:00Z')} – ${time('Europe/London', '2026-12-09T17:00:00Z')}`)).toBe(true);
    expect(newYork?.label).toBe('New York');
    expect(newYork?.value.endsWith(`${time('America/New_York', '2026-12-09T14:00:00Z')} – ${time('America/New_York', '2026-12-09T17:00:00Z')}`)).toBe(true);
    const none = route('when can london and tokyo meet', DEFAULT_TOOLS, now);
    if (none?.tool !== 'datetime') throw new Error('expected datetime');
    expect((await runTool(none, now)).card?.headline).toBe('No overlap');
  });
});
