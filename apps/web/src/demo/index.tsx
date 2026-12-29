/**
 * Demo mode (VITE_DEMO=1 builds only, loaded lazily from main.tsx). Installs
 * an in-browser backend behind the app's normal interfaces: `fetch('/api/…')`
 * and `new EventSource('/api/projects/:id/stream')` are answered locally, so
 * the app's own code runs unchanged.
 */
import { createRoot } from 'react-dom/client';
import type { QueryClient } from '@tanstack/react-query';
import { DemoAlerts } from './alerts';
import { DemoBackend } from './backend';
import { DemoBar, type DemoController } from './DemoBar';
import { EngineClient } from './engine-client';
import type { IncidentWindow } from './engine/world';
import { createDemoEventSource, LiveBus } from './live';
import { DEMO_PROJECTS, DEMO_RATE, DemoStore } from './state';
import './demo.css';

const MINUTE = 60_000;

const INCIDENTS: Record<IncidentWindow['type'], { seconds: number; factor: number; title: string }> = {
  spike: { seconds: 180, factor: 4, title: 'Demo incident: traffic spike (×4)' },
  errors: { seconds: 300, factor: 1, title: 'Demo incident: checkout errors' },
  outage: { seconds: 180, factor: 1, title: 'Demo incident: partial outage' },
};

function isApiPath(pathname: string): boolean {
  return pathname.startsWith('/api/') || pathname.startsWith(`${import.meta.env.BASE_URL}api/`);
}

export async function installDemo(queryClient: QueryClient): Promise<void> {
  const store = new DemoStore();
  const now = Date.now();
  const engine = new EngineClient({
    now,
    projects: DEMO_PROJECTS.map((p) => ({ id: p.id, profile: p.profile, rate: DEMO_RATE * p.share, seed: 7919 * p.id })),
    incidents: store.state.incidents,
  });
  const bus = new LiveBus(engine);
  const alerts = new DemoAlerts(store, engine, bus);
  const backend = new DemoBackend(store, engine, alerts);

  // fetch: same-origin /api/* goes to the demo backend, everything else to the network.
  const realFetch = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = input instanceof Request ? input : null;
    const url = new URL(req ? req.url : String(input), window.location.href);
    if (url.origin !== window.location.origin || !isApiPath(url.pathname)) return realFetch(input, init);
    const method = (init?.method ?? req?.method ?? 'GET').toUpperCase();
    const text = typeof init?.body === 'string' ? init.body : req && method !== 'GET' ? await req.text() : undefined;
    let body: unknown;
    try {
      body = text ? JSON.parse(text) : undefined;
    } catch {
      body = undefined;
    }
    return backend.handle(method, url, body, new Headers(init?.headers ?? req?.headers));
  };
  window.EventSource = createDemoEventSource(bus, window.EventSource);

  // <a href="/api/…csv" download> can't hit a server here: fetch it through the backend instead.
  document.addEventListener(
    'click',
    (e) => {
      const a = (e.target as Element | null)?.closest?.('a[download]');
      if (!(a instanceof HTMLAnchorElement)) return;
      const url = new URL(a.href, window.location.href);
      if (url.origin !== window.location.origin || !isApiPath(url.pathname)) return;
      e.preventDefault();
      void window.fetch(url).then(async (res) => {
        const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? 'export.csv';
        const href = URL.createObjectURL(await res.blob());
        const link = Object.assign(document.createElement('a'), { href, download: name });
        link.click();
        setTimeout(() => URL.revokeObjectURL(href), 10_000);
      });
    },
    true,
  );

  void engine.ready.then(async () => {
    if (!store.state.replayed) await alerts.replay(now - 24 * 60 * MINUTE, now);
    alerts.start();
    void queryClient.invalidateQueries({ queryKey: ['rules'] });
    void queryClient.invalidateQueries({ queryKey: ['alert-events'] });
    void queryClient.invalidateQueries({ queryKey: ['notifications'] });
  });

  const controller: DemoController = {
    store,
    setRole: (role) => {
      store.update((s) => (s.role = role));
      void queryClient.invalidateQueries();
    },
    activeIncident: () => {
      const t = Date.now();
      return store.state.incidents.find((i) => t >= i.start && t < i.until) ?? null;
    },
    triggerIncident: (type) => {
      const spec = INCIDENTS[type];
      const start = Date.now();
      // As in the generator: errors and outages hit the storefront, a spike hits every project.
      const pids = type === 'spike' ? DEMO_PROJECTS.map((p) => p.id) : [1];
      const windows = pids.map((projectId) => ({ projectId, type, start, until: start + spec.seconds * 1000, factor: spec.factor }));
      store.update((s) => {
        s.incidents.push(...windows);
        s.annotations.push({ id: store.id(), projectId: 1, ts: start, kind: 'incident', title: spec.title, createdAt: new Date(start).toISOString() });
      });
      for (const incident of windows) void engine.call('incident', { incident });
      void queryClient.invalidateQueries({ queryKey: ['annotations'] });
      // Show it where it is visible soonest: traffic changes in the overview's 1-minute
      // buckets (a 24h chart only shows them once the 5-minute bucket closes), checkout
      // errors in the rule's value on the alerts page.
      const target = `${import.meta.env.BASE_URL}p/1/${type === 'errors' ? 'alerts' : 'overview?range=1h'}`;
      if (window.location.pathname + window.location.search !== target) {
        window.history.pushState(null, '', target);
        window.dispatchEvent(new PopStateEvent('popstate'));
      }
    },
    reset: () => {
      DemoStore.clear();
      window.location.reload();
    },
  };

  const host = document.createElement('div');
  host.id = 'demo-root';
  document.body.appendChild(host);
  createRoot(host).render(<DemoBar controller={controller} />);
}
