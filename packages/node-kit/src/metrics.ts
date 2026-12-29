import { createServer, type Server } from 'node:http';
import { collectDefaultMetrics, Registry } from 'prom-client';

export function createRegistry(service: string): Registry {
  const registry = new Registry();
  registry.setDefaultLabels({ service });
  collectDefaultMetrics({ register: registry });
  return registry;
}

/**
 * Prometheus scrape endpoint on its own port, so /metrics is never exposed on
 * the public ingest/API listener and keeps answering when that one is saturated.
 */
export function startMetricsServer(
  registry: Registry,
  port: number,
  health: () => Promise<boolean> | boolean = () => true,
): Promise<Server> {
  const server = createServer((req, res) => {
    void (async () => {
      if (req.url === '/metrics') {
        res.setHeader('content-type', registry.contentType);
        res.end(await registry.metrics());
      } else if (req.url === '/healthz') {
        const ok = await Promise.resolve(health()).catch(() => false);
        res.statusCode = ok ? 200 : 503;
        res.end(ok ? 'ok' : 'unhealthy');
      } else {
        res.statusCode = 404;
        res.end();
      }
    })().catch((err: unknown) => {
      res.statusCode = 500;
      res.end(String(err));
    });
  });
  return new Promise((resolve) => server.listen(port, '0.0.0.0', () => resolve(server)));
}
