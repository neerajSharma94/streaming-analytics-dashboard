/// <reference lib="webworker" />
import { tasks, type Tasks } from './tasks';

interface Request {
  id: number;
  fn: keyof Tasks;
  arg: unknown;
}

self.onmessage = (e: MessageEvent<Request>) => {
  const { id, fn, arg } = e.data;
  try {
    const result = (tasks[fn] as (a: unknown) => unknown)(arg);
    self.postMessage({ id, result });
  } catch (err) {
    self.postMessage({ id, error: (err as Error).message });
  }
};
