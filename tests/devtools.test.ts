import { describe, expect, it } from 'vitest';
import { answerDev, describeCron, detectDev, ipText, parseIp, subnet } from '../src/onebox/devtools';
import { DEFAULT_TOOLS, route } from '../src/onebox/router';

const answer = (q: string) => {
  const i = detectDev(q);
  if (!i) throw new Error(`not detected: ${q}`);
  return answerDev(i);
};

describe('subnets', () => {
  it('parses addresses', () => {
    expect(parseIp('192.168.1.10')).toBe(3232235786);
    expect(ipText(3232235786)).toBe('192.168.1.10');
    expect(parseIp('256.1.1.1')).toBeNull();
    expect(parseIp('01.1.1.1')).toBeNull();
  });

  it('calculates', () => {
    const n = subnet(parseIp('192.168.1.10') ?? 0, 24);
    expect([n.network, n.broadcast, n.first, n.last, n.mask].map(ipText)).toEqual(['192.168.1.0', '192.168.1.255', '192.168.1.1', '192.168.1.254', '255.255.255.0']);
    expect(n.usable).toBe(254);
    expect(subnet(0, 0).usable).toBe(4294967294);
    expect(subnet(parseIp('10.0.0.1') ?? 0, 31).usable).toBe(2);
    expect(subnet(parseIp('10.0.0.1') ?? 0, 32).usable).toBe(1);
  });

  it('answers', () => {
    const a = answer('192.168.1.10/24');
    expect(a.card?.headline).toBe('192.168.1.0/24');
    expect(a.card?.rows?.find((r) => r.label === 'Address type')?.value).toBe('private (RFC 1918)');
    expect(answer('subnet 10.0.0.0 255.255.240.0').card?.headline).toBe('10.0.0.0/20');
    expect(answer('what is 8.8.8.8/32').card?.rows?.find((r) => r.label === 'Broadcast')?.value).toBe('none');
    expect(detectDev('10.0.0.0 255.255.240.0')).toBeNull();
    expect(detectDev('subnet 10.0.0.0 255.0.255.0')).toBeNull();
    expect(detectDev('1.2.3.4/33')).toBeNull();
  });

  it('names special-purpose blocks', () => {
    const kind = (q: string) => answer(q).card?.rows?.find((r) => r.label === 'Address type')?.value;
    expect(kind('192.0.2.1/24')).toBe('documentation (TEST-NET)');
    expect(kind('198.51.100.7/32')).toBe('documentation (TEST-NET)');
    expect(kind('203.0.113.0/24')).toBe('documentation (TEST-NET)');
    expect(kind('198.19.0.1/32')).toBe('benchmarking');
    expect(kind('0.0.0.0/8')).toBe('this network (not routable)');
    expect(kind('8.8.8.8/32')).toBe('public');
    expect(kind('198.20.0.1/32')).toBe('public');
  });
});

describe('cron', () => {
  it.each([
    ['0 9 * * 1-5', 'At 09:00 on Monday to Friday'],
    ['*/15 * * * *', 'Every 15 minutes'],
    ['30 2 1 * *', 'At 02:30 on day 1 of the month'],
    ['0 0 * jan,jul sun', 'At 00:00 on Sunday in January and July'],
    ['0 */6 * * *', 'At 00:00, 06:00, 12:00 and 18:00'],
    ['0 */2 * * *', 'At minute 0, every 2 hours'],
    ['5 * * * *', 'At minute 5 of every hour'],
    ['* * * * *', 'Every minute'],
    ['0 8,12,18 * * *', 'At 08:00, 12:00 and 18:00'],
    ['0 9 13 * 5', 'At 09:00 on day 13 of the month or on Friday'],
    ['0 0 * * 7', 'At 00:00 on Sunday'],
    // A step that doesn't divide the hour or day restarts there, so name the values.
    ['*/7 * * * *', 'At minute 0, 7, 14, 21, 28, 35, 42, 49 and 56 of every hour'],
    ['*/30 */5 * * *', 'Every 30 minutes past hour 0, 5, 10, 15 and 20'],
    // A day field that starts with "*" makes both days required.
    ['0 9 1-10/2 * */2', 'At 09:00 on day 1, 3, 5, 7 and 9 of the month and on Sunday, Tuesday, Thursday and Saturday'],
  ])('%s', (expr, words) => {
    expect(describeCron(expr.split(' '))).toBe(words);
  });

  it('rejects bad expressions', () => {
    expect(describeCron('60 * * * *'.split(' '))).toBeNull();
    expect(describeCron('* 24 * * *'.split(' '))).toBeNull();
    expect(describeCron('* * 0 * *'.split(' '))).toBeNull();
    expect(describeCron('* * * foo *'.split(' '))).toBeNull();
    expect(describeCron('5-1 * * * *'.split(' '))).toBeNull();
    expect(describeCron('*-5 * * * *'.split(' '))).toBeNull();
    expect(describeCron('0 9 * * *-3'.split(' '))).toBeNull();
  });

  it('detects and answers', () => {
    expect(detectDev('explain cron 0 9 * * 1-5')).toEqual({ kind: 'cron', fields: ['0', '9', '*', '*', '1-5'] });
    expect(detectDev('what does "*/5 * * * *" mean in cron')).toMatchObject({ kind: 'cron' });
    expect(answer('cron: 0 9 13 * 5').card?.sub).toContain('either day');
    const stepped = answer('cron 0 9 */2 * 1');
    expect(stepped.card?.headline).toContain('of the month and on Monday');
    expect(stepped.card?.sub).not.toContain('either day');
    expect(stepped.markdown).not.toContain('runs on either');
    // "?" is a wildcard in the last field, not a question mark.
    expect(detectDev('cron 0 9 * * ?')).toEqual({ kind: 'cron', fields: ['0', '9', '*', '*', '?'] });
    expect(detectDev('what does 0 9 * * 1 mean in cron?')).toMatchObject({ kind: 'cron' });
    expect(detectDev('cron 0 9 * * 1?')).toEqual({ kind: 'cron', fields: ['0', '9', '*', '*', '1'] });
    expect(detectDev('cron 0 9 * *')).toBeNull();
    expect(detectDev('what is cron')).toBeNull();
  });

  it('routes', () => {
    expect(route('cron 0 9 * * 1-5', DEFAULT_TOOLS)?.tool).toBe('dev');
    expect(route('192.168.0.0/16', DEFAULT_TOOLS)?.tool).toBe('dev');
  });
});
