import { createHmac } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import type { Logger } from 'pino';
import type { Pool } from '@driftline/db';
import type { AlertMetrics } from './metrics.js';

interface Delivery {
  id: number;
  url: string;
  payload: unknown;
  attempts: number;
  max_attempts: number;
}

/** Exponential backoff with full jitter: 5 s, 10 s, 20 s ... capped at 10 min. */
export function backoffMs(attempt: number, random = Math.random): number {
  const cap = Math.min(600_000, 5_000 * 2 ** Math.max(0, attempt - 1));
  return Math.round(cap / 2 + random() * (cap / 2));
}

/** Stripe-style signature: t=<unix>,v1=<hex HMAC-SHA256 of "t.body">. */
export function signPayload(secret: string, body: string, timestamp: number): string {
  const sig = createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
  return `t=${timestamp},v1=${sig}`;
}

export function isPrivateAddress(ip: string): boolean {
  if (isIP(ip) === 6) {
    const v = ip.toLowerCase();
    return v === '::1' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe80') || v.startsWith('::ffff:127.') || v === '::';
  }
  const [a = 0, b = 0] = ip.split('.').map(Number);
  return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
}

/**
 * Delivers the webhook outbox. Rows are claimed with FOR UPDATE SKIP LOCKED
 * and leased by pushing next_attempt_at forward, so any number of workers can
 * run and a worker that dies mid-request just lets the lease lapse.
 */
export class WebhookDispatcher {
  constructor(
    private pool: Pool,
    private opts: {
      secret: string;
      timeoutMs: number;
      allowPrivate: boolean;
      metrics?: AlertMetrics;
      log?: Logger;
      fetchImpl?: typeof fetch;
    },
  ) {}

  async claim(limit = 10): Promise<Delivery[]> {
    const r = await this.pool.query<Delivery>(
      `UPDATE webhook_deliveries d SET attempts = d.attempts + 1, next_attempt_at = now() + interval '2 minutes'
       WHERE d.id IN (
         SELECT id FROM webhook_deliveries
         WHERE status = 'pending' AND next_attempt_at <= now()
         ORDER BY next_attempt_at LIMIT $1 FOR UPDATE SKIP LOCKED)
       RETURNING d.id, d.url, d.payload, d.attempts, d.max_attempts`,
      [limit],
    );
    return r.rows;
  }

  async runOnce(): Promise<number> {
    const batch = await this.claim();
    await Promise.all(batch.map((d) => this.deliver(d)));
    return batch.length;
  }

  private async assertPublic(url: string): Promise<void> {
    if (this.opts.allowPrivate) return;
    const host = new URL(url).hostname.replace(/^\[|\]$/g, '');
    const addrs = isIP(host) ? [{ address: host }] : await lookup(host, { all: true });
    if (addrs.some((a) => isPrivateAddress(a.address))) throw new Error('webhook target resolves to a private address');
  }

  private async deliver(d: Delivery): Promise<void> {
    const body = JSON.stringify(d.payload);
    const ts = Math.floor(Date.now() / 1000);
    let status: number | null = null;
    let error: string | null = null;
    try {
      await this.assertPublic(d.url);
      const res = await (this.opts.fetchImpl ?? fetch)(d.url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'user-agent': 'Driftline-Webhooks/1.0',
          'x-driftline-delivery': String(d.id),
          'x-driftline-signature': signPayload(this.opts.secret, body, ts),
        },
        body,
        redirect: 'manual',
        signal: AbortSignal.timeout(this.opts.timeoutMs),
      });
      status = res.status;
      if (res.status < 200 || res.status >= 300) error = `HTTP ${res.status}`;
    } catch (err) {
      error = (err as Error).message;
    }

    if (!error) {
      this.opts.metrics?.webhooks.inc({ result: 'delivered' });
      await this.pool.query(
        `UPDATE webhook_deliveries SET status = 'delivered', delivered_at = now(), last_status = $2, last_error = NULL WHERE id = $1`,
        [d.id, status],
      );
      return;
    }
    const exhausted = d.attempts >= d.max_attempts;
    this.opts.metrics?.webhooks.inc({ result: exhausted ? 'failed' : 'retry' });
    this.opts.log?.warn({ deliveryId: d.id, attempt: d.attempts, error }, exhausted ? 'webhook failed permanently' : 'webhook failed, will retry');
    await this.pool.query(
      `UPDATE webhook_deliveries SET status = $2, last_status = $3, last_error = $4,
              next_attempt_at = now() + make_interval(secs => $5)
       WHERE id = $1`,
      [d.id, exhausted ? 'failed' : 'pending', status, error.slice(0, 500), backoffMs(d.attempts) / 1000],
    );
  }
}
