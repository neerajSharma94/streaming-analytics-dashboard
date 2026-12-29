import { describe, expect, it } from 'vitest';
import { normalizePath, normalizeReferrer, parseUserAgent } from '../src/index.js';

describe('parseUserAgent', () => {
  it.each([
    [
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 Edg/131.0',
      { device: 'desktop', browser: 'Edge', os: 'Windows' },
    ],
    [
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15',
      { device: 'desktop', browser: 'Safari', os: 'macOS' },
    ],
    [
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36',
      { device: 'mobile', browser: 'Chrome', os: 'Android' },
    ],
    [
      'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
      { device: 'tablet', browser: 'Safari', os: 'iOS' },
    ],
    ['Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0', { device: 'desktop', browser: 'Firefox', os: 'Linux' }],
    ['Googlebot/2.1 (+http://www.google.com/bot.html)', { device: 'bot', browser: 'Bot', os: 'Unknown' }],
  ])('%s', (ua, expected) => {
    expect(parseUserAgent(ua)).toEqual(expected);
  });

  it('handles a missing UA', () => {
    expect(parseUserAgent(undefined).device).toBe('unknown');
  });
});

describe('normalizeReferrer', () => {
  it('reduces to host and strips www', () => {
    expect(normalizeReferrer('https://www.news.ycombinator.com/item?id=1')).toBe('news.ycombinator.com');
  });
  it('drops self referrals and garbage', () => {
    expect(normalizeReferrer('https://shop.example/a', 'www.shop.example')).toBeNull();
    expect(normalizeReferrer('not a url')).toBeNull();
    expect(normalizeReferrer(undefined)).toBeNull();
  });
});

describe('normalizePath', () => {
  it.each([
    ['/pricing/', '/pricing'],
    ['/a//b?x=1#y', '/a/b'],
    ['docs', '/docs'],
    ['/', '/'],
  ])('%s → %s', (input, out) => expect(normalizePath(input)).toBe(out));

  it('falls back to the URL path', () => {
    expect(normalizePath(undefined, 'https://x.dev/blog/post-1?ref=a')).toBe('/blog/post-1');
  });
});
