import type { LiveSnapshot, LiveTailEvent, Notification } from '@driftline/shared';
import type { EngineClient } from './engine-client';

type Push = (event: 'snapshot' | 'tail' | 'notification', data: unknown) => void;

/**
 * Fan-out of the worker's once-a-second live messages (and the demo alert
 * evaluator's notifications) to every open stream, like the API's LiveHub.
 */
export class LiveBus {
  private clients = new Map<number, Set<Push>>();
  private last = new Map<number, LiveSnapshot>();

  constructor(private engine: EngineClient) {
    engine.onLive((pid, snapshot, tail) => {
      this.last.set(pid, snapshot);
      for (const push of this.clients.get(pid) ?? []) {
        push('snapshot', snapshot);
        if (tail.length) push('tail', tail satisfies LiveTailEvent[]);
      }
    });
  }

  private resubscribe(): void {
    void this.engine.call('subscribe', { pids: [...this.clients.keys()] });
  }

  add(pid: number, push: Push): () => void {
    let set = this.clients.get(pid);
    if (!set) {
      this.clients.set(pid, (set = new Set()));
      this.resubscribe();
    }
    set.add(push);
    // First snapshot right away, as the real hub does.
    const snap = this.last.get(pid);
    if (snap) queueMicrotask(() => push('snapshot', snap));
    return () => {
      set.delete(push);
      if (set.size === 0) {
        this.clients.delete(pid);
        this.resubscribe();
      }
    };
  }

  notify(pid: number, n: Notification): void {
    for (const push of this.clients.get(pid) ?? []) push('notification', n);
  }
}

/**
 * Drop-in EventSource for `/api/projects/:pid/stream`: the app's LiveProvider
 * talks to it exactly as it talks to the server's Server-Sent Events stream
 * (named `snapshot`, `tail` and `notification` events with JSON data).
 * Any other URL is handed to the browser's real EventSource.
 */
export function createDemoEventSource(bus: LiveBus, Real: typeof EventSource | undefined): typeof EventSource {
  class DemoEventSource extends EventTarget {
    static readonly CONNECTING = 0;
    static readonly OPEN = 1;
    static readonly CLOSED = 2;
    readonly CONNECTING = 0;
    readonly OPEN = 1;
    readonly CLOSED = 2;
    readonly url: string;
    readonly withCredentials = false;
    readyState = 0;
    onopen: ((this: EventSource, ev: Event) => unknown) | null = null;
    onmessage: ((this: EventSource, ev: MessageEvent) => unknown) | null = null;
    onerror: ((this: EventSource, ev: Event) => unknown) | null = null;
    private unsubscribe: (() => void) | null = null;

    constructor(url: string | URL, init?: EventSourceInit) {
      super();
      const u = new URL(String(url), window.location.href);
      this.url = u.href;
      const m = /\/api\/projects\/(\d+)\/stream$/.exec(u.pathname);
      if (!m) {
        if (!Real) throw new Error('EventSource unavailable');
        return new Real(url, init) as unknown as DemoEventSource;
      }
      const pid = Number(m[1]);
      setTimeout(() => {
        if (this.readyState === 2) return;
        this.readyState = 1;
        const open = new Event('open');
        this.onopen?.call(this as unknown as EventSource, open);
        this.dispatchEvent(open);
        this.unsubscribe = bus.add(pid, (event, data) => {
          if (this.readyState !== 1) return;
          this.dispatchEvent(new MessageEvent(event, { data: JSON.stringify(data) }));
        });
      }, 0);
    }

    close(): void {
      this.readyState = 2;
      this.unsubscribe?.();
      this.unsubscribe = null;
    }
  }
  return DemoEventSource as unknown as typeof EventSource;
}
