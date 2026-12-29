import type { ServerResponse } from 'node:http';
import type { Logger } from 'pino';
import type { Redis } from '@driftline/node-kit';
import { KEYS, type LiveDelta, type LiveTailEvent, type Notification } from '@driftline/shared';
import type { ApiMetrics } from '../metrics.js';
import { readLiveSnapshot } from './snapshot.js';

interface Client {
  id: number;
  res: ServerResponse;
  projectId: number;
}

const MAX_BUFFERED_BYTES = 1_000_000;
const TAIL_BUFFER = 100;

/**
 * Server-Sent Events fan-out. Each API instance holds ONE pattern
 * subscription to Redis (not one per browser tab), keeps its local clients
 * grouped by project, and once a second computes a single live snapshot per
 * project that has viewers. Tail events are coalesced between ticks, so a
 * 5,000 events/s project still costs each client one small message per second.
 * Any number of API instances can run behind a load balancer: every
 * instance receives every delta via pub/sub.
 */
export class LiveHub {
  private clients = new Map<number, Set<Client>>();
  private tail = new Map<number, LiveTailEvent[]>();
  private nextId = 1;
  private ticker: NodeJS.Timeout | undefined;
  private heartbeat: NodeJS.Timeout | undefined;

  constructor(
    private sub: Redis,
    private redis: Redis,
    private metrics?: ApiMetrics,
    private log?: Logger,
    private tickMs = 1000,
  ) {}

  async start(): Promise<void> {
    this.sub.on('pmessage', (_pattern: string, channel: string, message: string) => this.onMessage(channel, message));
    await this.sub.psubscribe(KEYS.livePattern, KEYS.notifyPattern);
    this.ticker = setInterval(() => void this.tick(), this.tickMs);
    this.heartbeat = setInterval(() => this.broadcastComment('hb'), 15_000);
  }

  async stop(): Promise<void> {
    if (this.ticker) clearInterval(this.ticker);
    if (this.heartbeat) clearInterval(this.heartbeat);
    for (const set of this.clients.values()) for (const c of set) c.res.end();
    this.clients.clear();
    await this.sub.punsubscribe().catch(() => undefined);
  }

  get size(): number {
    let n = 0;
    for (const s of this.clients.values()) n += s.size;
    return n;
  }

  /** Register an already-hijacked response as an SSE stream. Returns an unsubscribe function. */
  add(projectId: number, res: ServerResponse): () => void {
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      // Tell nginx (and similar proxies) not to buffer the stream.
      'x-accel-buffering': 'no',
    });
    res.write('retry: 3000\n\n');
    const client: Client = { id: this.nextId++, res, projectId };
    let set = this.clients.get(projectId);
    if (!set) this.clients.set(projectId, (set = new Set()));
    set.add(client);
    this.metrics?.sseClients.set(this.size);
    // Send the first snapshot right away instead of waiting for the next tick.
    void readLiveSnapshot(this.redis, projectId)
      .then((s) => this.send(client, 'snapshot', s))
      .catch(() => undefined);
    return () => this.remove(client);
  }

  private remove(client: Client): void {
    const set = this.clients.get(client.projectId);
    set?.delete(client);
    if (set && set.size === 0) {
      this.clients.delete(client.projectId);
      this.tail.delete(client.projectId);
    }
    this.metrics?.sseClients.set(this.size);
  }

  private onMessage(channel: string, message: string): void {
    const parts = channel.split(':');
    const projectId = Number(parts[2]);
    if (!this.clients.has(projectId)) return;
    try {
      if (parts[1] === 'live') {
        const delta = JSON.parse(message) as LiveDelta;
        const buf = this.tail.get(projectId) ?? [];
        buf.push(...delta.sample);
        if (buf.length > TAIL_BUFFER) buf.splice(0, buf.length - TAIL_BUFFER);
        this.tail.set(projectId, buf);
      } else if (parts[1] === 'notify') {
        const n = JSON.parse(message) as Notification;
        for (const c of this.clients.get(projectId) ?? []) this.send(c, 'notification', n);
      }
    } catch (err) {
      this.log?.warn({ err, channel }, 'bad pub/sub message');
    }
  }

  private async tick(): Promise<void> {
    const projects = [...this.clients.keys()];
    await Promise.all(
      projects.map(async (projectId) => {
        try {
          const snapshot = await readLiveSnapshot(this.redis, projectId);
          const tail = this.tail.get(projectId) ?? [];
          this.tail.set(projectId, []);
          tail.sort((a, b) => a.ts - b.ts);
          for (const c of this.clients.get(projectId) ?? []) {
            this.send(c, 'snapshot', snapshot);
            if (tail.length) this.send(c, 'tail', tail);
          }
        } catch (err) {
          this.log?.warn({ err, projectId }, 'live tick failed');
        }
      }),
    );
  }

  private send(c: Client, event: string, data: unknown): void {
    // A client that stopped reading gets dropped instead of growing our memory.
    if (c.res.writableLength > MAX_BUFFERED_BYTES) {
      this.log?.warn({ client: c.id }, 'dropping slow SSE client');
      c.res.destroy();
      this.remove(c);
      return;
    }
    c.res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    this.metrics?.sseMessages.inc({ event });
  }

  private broadcastComment(text: string): void {
    for (const set of this.clients.values()) for (const c of set) c.res.write(`: ${text}\n\n`);
  }
}
