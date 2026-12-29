import type { Logger } from 'pino';

type Task = () => Promise<unknown> | unknown;

/** Run cleanup tasks in order on SIGTERM/SIGINT, with a hard deadline. */
export function onShutdown(log: Logger, tasks: Task[], timeoutMs = 15_000): void {
  let stopping = false;
  const handler = (signal: string) => {
    if (stopping) return;
    stopping = true;
    log.info({ signal }, 'shutting down');
    const timer = setTimeout(() => {
      log.error('shutdown timed out, forcing exit');
      process.exit(1);
    }, timeoutMs);
    timer.unref();
    void (async () => {
      for (const t of tasks) {
        try {
          await t();
        } catch (err) {
          log.error({ err }, 'shutdown task failed');
        }
      }
      process.exit(0);
    })();
  };
  process.on('SIGTERM', () => handler('SIGTERM'));
  process.on('SIGINT', () => handler('SIGINT'));
}
