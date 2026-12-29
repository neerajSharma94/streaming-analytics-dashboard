import { tasks, type Tasks } from './tasks';

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void };

let worker: Worker | null = null;
let seq = 0;
const pending = new Map<number, Pending>();

function getWorker(): Worker | null {
  if (typeof Worker === 'undefined') return null;
  if (!worker) {
    worker = new Worker(new URL('./analytics.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e: MessageEvent<{ id: number; result?: unknown; error?: string }>) => {
      const p = pending.get(e.data.id);
      if (!p) return;
      pending.delete(e.data.id);
      if (e.data.error) p.reject(new Error(e.data.error));
      else p.resolve(e.data.result);
    };
  }
  return worker;
}

/** Run a task off the main thread (inline where Workers don't exist, e.g. tests). */
export function runTask<K extends keyof Tasks>(fn: K, arg: Parameters<Tasks[K]>[0]): Promise<ReturnType<Tasks[K]>> {
  const w = getWorker();
  if (!w) return Promise.resolve((tasks[fn] as (a: unknown) => ReturnType<Tasks[K]>)(arg));
  const id = ++seq;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
    w.postMessage({ id, fn, arg });
  });
}
