import { LIMITS, PAGEVIEW_EVENT, IDENTIFY_EVENT, type EnrichedEvent, type ParsedClientEvent } from './events.js';

export type Device = EnrichedEvent['device'];

export interface UserAgentInfo {
  device: Device;
  browser: string;
  os: string;
}

/**
 * Deliberately small UA classifier: analytics needs coarse buckets, not a
 * 200 kB regex database on the hot ingest path.
 */
export function parseUserAgent(ua: string | undefined): UserAgentInfo {
  if (!ua) return { device: 'unknown', browser: 'Unknown', os: 'Unknown' };
  const s = ua.toLowerCase();
  if (/bot|crawler|spider|crawling|headless/.test(s)) return { device: 'bot', browser: 'Bot', os: 'Unknown' };

  let os = 'Unknown';
  if (/iphone|ipad|ipod/.test(s)) os = 'iOS';
  else if (s.includes('android')) os = 'Android';
  else if (s.includes('windows')) os = 'Windows';
  else if (s.includes('mac os x') || s.includes('macintosh')) os = 'macOS';
  else if (s.includes('cros')) os = 'ChromeOS';
  else if (s.includes('linux')) os = 'Linux';

  let browser = 'Other';
  if (s.includes('edg/')) browser = 'Edge';
  else if (s.includes('opr/') || s.includes('opera')) browser = 'Opera';
  else if (s.includes('firefox/') || s.includes('fxios/')) browser = 'Firefox';
  else if (s.includes('samsungbrowser/')) browser = 'Samsung Internet';
  else if (s.includes('chrome/') || s.includes('crios/')) browser = 'Chrome';
  else if (s.includes('safari/')) browser = 'Safari';

  let device: Device = 'desktop';
  if (/ipad|tablet/.test(s) || (s.includes('android') && !s.includes('mobile'))) device = 'tablet';
  else if (/mobi|iphone|ipod|android/.test(s)) device = 'mobile';

  return { device, browser, os };
}

/** Reduce a referrer URL to its registrable-ish host, dropping "www." and self-referrals. */
export function normalizeReferrer(referrer: string | undefined, selfHost?: string): string | null {
  if (!referrer) return null;
  try {
    const host = new URL(referrer).hostname.toLowerCase().replace(/^www\./, '');
    if (!host) return null;
    if (selfHost && host === selfHost.toLowerCase().replace(/^www\./, '')) return null;
    return host.slice(0, 255);
  } catch {
    return null;
  }
}

/** Strip query string and fragment, collapse duplicate slashes, keep it bounded. */
export function normalizePath(path: string | undefined, url?: string): string | null {
  let p = path;
  if (!p && url) {
    try {
      p = new URL(url).pathname;
    } catch {
      return null;
    }
  }
  if (!p) return null;
  p = p.split(/[?#]/)[0] ?? '';
  p = p.replace(/\/{2,}/g, '/');
  if (!p.startsWith('/')) p = `/${p}`;
  if (p.length > 1 && p.endsWith('/')) p = p.slice(0, -1);
  return p.slice(0, LIMITS.maxStringLength);
}

export function resolveTimestamp(input: string | number | undefined, now: number): number | null {
  if (input === undefined) return now;
  const ts = typeof input === 'number' ? input : Date.parse(input);
  if (!Number.isFinite(ts)) return null;
  if (ts < now - LIMITS.maxPastMs) return null;
  // Clamp small future skew instead of rejecting: the client clock is wrong, the event is real.
  if (ts > now + LIMITS.maxFutureMs) return null;
  return Math.min(ts, now);
}

export interface EnrichOptions {
  projectId: number;
  now: number;
  /** Fallback idempotency key when the client did not send one. */
  generateId: () => string;
  userAgent?: string;
  selfHost?: string;
}

export type EnrichResult = { ok: true; event: EnrichedEvent } | { ok: false; error: string };

export function enrichEvent(e: ParsedClientEvent, opts: EnrichOptions): EnrichResult {
  const ts = resolveTimestamp(e.timestamp, opts.now);
  if (ts === null) return { ok: false, error: 'timestamp out of accepted range' };

  const name = e.type === 'page' ? (e.event ?? PAGEVIEW_EVENT) : e.type === 'identify' ? IDENTIFY_EVENT : e.event;
  if (!name) return { ok: false, error: 'missing event name' };

  const ua = parseUserAgent(e.context?.userAgent ?? opts.userAgent);
  const distinctId = e.userId ?? e.anonymousId;
  if (!distinctId) return { ok: false, error: 'missing identity' };

  const properties: EnrichedEvent['properties'] = { ...(e.properties ?? {}) };
  if (e.type === 'identify' && e.userId && e.anonymousId) properties.$anonymous_id = e.anonymousId;

  return {
    ok: true,
    event: {
      projectId: opts.projectId,
      messageId: e.messageId ?? opts.generateId(),
      name,
      type: e.type,
      distinctId,
      sessionId: e.sessionId ?? null,
      ts,
      receivedAt: opts.now,
      path: normalizePath(e.context?.page?.path, e.context?.page?.url),
      referrer: normalizeReferrer(e.context?.page?.referrer, opts.selfHost),
      country: e.context?.country ?? null,
      device: ua.device,
      browser: ua.browser,
      os: ua.os,
      properties,
    },
  };
}
