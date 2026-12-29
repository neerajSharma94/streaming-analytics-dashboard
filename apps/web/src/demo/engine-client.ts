import type { LiveSnapshot, LiveTailEvent } from '@driftline/shared';
import type { InitArgs } from './engine/engine.worker';

type LiveListener = (pid: number, snapshot: LiveSnapshot, tail: LiveTailEvent[]) => void;

/** Main-thread handle on the demo engine worker: promise-based calls plus live pushes. */
export class EngineClient {
  private worker: Worker;
  private seq = 0;
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private liveListeners = new Set<LiveListener>();
  readonly ready: Promise<unknown>;

  constructor(init: InitArgs) {
    this.worker = new Worker(new URL('./engine/engine.worker.ts', import.meta.url), { type: 'module', name: 'driftline-demo-engine' });
    this.worker.onmessage = (e: MessageEvent<{ id?: number; result?: unknown; error?: string; type?: string; pid?: number; snapshot?: LiveSnapshot; tail?: LiveTailEvent[] }>) => {
      const d = e.data;
      if (d.type === 'live') {
        for (const fn of this.liveListeners) fn(d.pid!, d.snapshot!, d.tail ?? []);
        return;
      }
      const p = this.pending.get(d.id!);
      if (!p) return;
      this.pending.delete(d.id!);
      if (d.error !== undefined) p.reject(new Error(d.error));
      else p.resolve(d.result);
    };
    this.ready = this.call('init', init);
  }

  call<T>(fn: string, args: unknown = {}): Promise<T> {
    const id = ++this.seq;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.worker.postMessage({ id, fn, args });
    });
  }

  onLive(fn: LiveListener): () => void {
    this.liveListeners.add(fn);
    return () => this.liveListeners.delete(fn);
  }
}
