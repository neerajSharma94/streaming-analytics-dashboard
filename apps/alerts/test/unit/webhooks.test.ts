import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { backoffMs, isPrivateAddress, signPayload } from '../../src/webhooks.js';

describe('webhook helpers', () => {
  it('backs off exponentially with jitter and a cap', () => {
    expect(backoffMs(1, () => 0)).toBe(2_500);
    expect(backoffMs(1, () => 1)).toBe(5_000);
    expect(backoffMs(3, () => 1)).toBe(20_000);
    expect(backoffMs(20, () => 1)).toBe(600_000);
    expect(backoffMs(20, () => 0)).toBe(300_000);
  });

  it('signs payloads so receivers can verify them', () => {
    const sig = signPayload('s3cret', '{"a":1}', 1_700_000_000);
    const expected = createHmac('sha256', 's3cret').update('1700000000.{"a":1}').digest('hex');
    expect(sig).toBe(`t=1700000000,v1=${expected}`);
  });

  it.each([
    ['10.1.2.3', true],
    ['127.0.0.1', true],
    ['172.20.0.5', true],
    ['172.32.0.5', false],
    ['192.168.1.10', true],
    ['169.254.169.254', true],
    ['100.64.0.1', true],
    ['8.8.8.8', false],
    ['::1', true],
    ['fd00::1', true],
    ['2606:4700::1111', false],
  ])('%s private=%s', (ip, priv) => {
    expect(isPrivateAddress(ip)).toBe(priv);
  });
});
