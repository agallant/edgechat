import { describe, expect, it } from 'vitest';
import { detectDate } from '../src/onebox/datetime';
import { detectMeeting, findOverlap } from '../src/onebox/meetings';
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
  ])('%s', (q, places, start, end) => {
    expect(detectMeeting(q)).toEqual({ kind: 'meeting', places, start, end });
  });

  it('needs at least two places', () => {
    expect(detectMeeting('meeting time for london')).toBeNull();
    expect(detectMeeting('when can we meet')).toBeNull();
    expect(detectDate('when can london and tokyo meet?', now)).toMatchObject({ kind: 'meeting' });
  });
});

describe('overlaps', () => {
  it('finds the shared hours', () => {
    const { slots } = findOverlap(['Europe/London', 'America/New_York'], 540, 1020, now);
    expect(slots.map((s) => [s.from.toISOString(), s.to.toISOString()])).toEqual([['2026-12-09T14:00:00.000Z', '2026-12-09T17:00:00.000Z']]);
  });

  it('suggests the least awkward hour when there is none', () => {
    const { slots, nearest } = findOverlap(['Europe/London', 'Asia/Tokyo'], 540, 1020, now);
    expect(slots).toEqual([]);
    expect(nearest).not.toBeNull();
  });

  it('answers', async () => {
    const r = route('meeting time for london and new york', DEFAULT_TOOLS, now);
    if (r?.tool !== 'datetime') throw new Error('expected datetime');
    const a = await runTool(r, now);
    expect(a.card?.headline).toBe('3 h overlap');
    expect(a.card?.rows?.[0]).toEqual({ label: 'London', value: '2:00 PM – 5:00 PM' });
    expect(a.card?.rows?.[1]).toEqual({ label: 'New York', value: '9:00 AM – 12:00 PM' });
    const none = route('when can london and tokyo meet', DEFAULT_TOOLS, now);
    if (none?.tool !== 'datetime') throw new Error('expected datetime');
    expect((await runTool(none, now)).card?.headline).toBe('No overlap');
  });
});
