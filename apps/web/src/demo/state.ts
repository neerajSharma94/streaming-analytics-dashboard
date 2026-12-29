/**
 * Everything a visitor can change in the demo (alert rules and their history,
 * notifications, dashboards, annotations, keys, projects, role) lives here and
 * is persisted to localStorage. Event data is not persisted: it's regenerated
 * by the worker on every load.
 */
import {
  alertRuleInputSchema,
  dashboardInputSchema,
  type AlertEvent,
  type AlertRule,
  type AlertRuleInput,
  type Annotation,
  type ApiKey,
  type Dashboard,
  type DashboardInput,
  type Notification,
  type Project,
} from '@driftline/shared';
import { diurnalFactor } from '../../../generator/src/model';
import type { Delivery } from '../api/hooks';
import type { IncidentWindow } from './engine/world';

const KEY = 'driftline-demo:v1';
const MINUTE = 60_000;
const HOUR = 3_600_000;

export const DEMO_USER = { id: 1, email: 'demo@driftline.dev', name: 'Demo Analyst' } as const;
export const DEMO_PASSWORD = 'driftline-demo';

/** Projects with simulated traffic (ids match the worker's project specs). */
export const DEMO_PROJECTS = [
  { id: 1, name: 'Acme Storefront', slug: 'acme-storefront', profile: 'storefront' as const, share: 1 },
  { id: 2, name: 'Nimbus Docs', slug: 'nimbus-docs', profile: 'docs' as const, share: 0.35 },
];
/** The generator's default --rate (peak events/s for the storefront). */
export const DEMO_RATE = 2;

export interface DemoState {
  version: 1;
  createdAt: number;
  signedIn: boolean;
  role: Project['role'];
  nextId: number;
  projects: Omit<Project, 'role'>[];
  keys: ApiKey[];
  rules: AlertRule[];
  alertEvents: AlertEvent[];
  notifications: Notification[];
  deliveries: Delivery[];
  dashboards: Dashboard[];
  annotations: Annotation[];
  incidents: IncidentWindow[];
  bannerDismissed: boolean;
  /** Rules have been replayed over the simulated history once. */
  replayed: boolean;
}

// Same rules and dashboard as packages/db/src/seed.ts.
const storefrontRules: AlertRuleInput[] = [
  {
    name: 'Checkout errors spike',
    metric: { type: 'event_count', event: 'checkout_error' },
    windowMinutes: 5,
    condition: { kind: 'threshold', comparator: 'gt', value: 3 },
    cooldownMinutes: 10,
  },
  {
    name: 'Pageview traffic anomaly',
    metric: { type: 'event_count', event: '$pageview' },
    windowMinutes: 5,
    condition: { kind: 'anomaly', zThreshold: 3, baselineWindows: 24, direction: 'both', minCount: 20 },
    cooldownMinutes: 15,
  },
  {
    name: 'Purchases dropped',
    metric: { type: 'event_count', event: 'purchase' },
    windowMinutes: 15,
    condition: { kind: 'threshold', comparator: 'lt', value: 1 },
    cooldownMinutes: 30,
  },
];

const storefrontDashboard: DashboardInput = {
  name: 'Growth overview',
  description: 'Acquisition, activation and revenue funnel at a glance.',
  range: '24h',
  widgets: [
    { type: 'kpi', id: 'k1', title: 'Pageviews', metric: 'events', event: '$pageview', span: 3 },
    { type: 'kpi', id: 'k2', title: 'Visitors', metric: 'users', event: null, span: 3 },
    { type: 'kpi', id: 'k3', title: 'Sessions', metric: 'sessions', event: null, span: 3 },
    { type: 'kpi', id: 'k4', title: 'Purchases', metric: 'events', event: 'purchase', span: 3 },
    { type: 'timeseries', id: 't1', title: 'Pageviews over time', metric: 'events', event: '$pageview', span: 8 },
    { type: 'live', id: 'l1', title: 'Live events / sec', span: 4 },
    { type: 'funnel', id: 'f1', title: 'Checkout funnel', steps: ['view_product', 'add_to_cart', 'checkout_started', 'purchase'], span: 6 },
    { type: 'breakdown', id: 'b1', title: 'Top referrers', dimension: 'referrer', event: '$pageview', limit: 8, span: 6 },
  ],
};

const iso = (t: number) => new Date(t).toISOString();

function seed(now: number): DemoState {
  let id = 1;
  const created = iso(now - 32 * 86_400_000);
  const rules: AlertRule[] = storefrontRules.map((input) => ({
    ...alertRuleInputSchema.parse(input),
    id: id++,
    projectId: 1,
    state: 'ok',
    lastEvaluatedAt: null,
    lastValue: null,
    lastTriggeredAt: null,
    createdAt: created,
  }));
  const dashboard: Dashboard = {
    ...dashboardInputSchema.parse(storefrontDashboard),
    id: id++,
    projectId: 1,
    shareToken: null,
    createdAt: created,
    updatedAt: iso(now - 3 * 86_400_000),
  };
  // A small story in the history: a release, then a payment-gateway incident
  // (replayed by the simulator, so the error spike is really in the data) and its fix.
  // Placed at the busiest moment of the last day so the error spike is unmistakable.
  let incidentStart = Math.floor((now - 5 * HOUR) / MINUTE) * MINUTE;
  for (let t = now - 20 * HOUR; t < now - 2 * HOUR; t += 10 * MINUTE) {
    if (diurnalFactor(t) > diurnalFactor(incidentStart)) incidentStart = Math.floor(t / MINUTE) * MINUTE;
  }
  const incidents: IncidentWindow[] = [{ projectId: 1, type: 'errors', start: incidentStart, until: incidentStart + 7 * MINUTE, factor: 1 }];
  const annotations: Annotation[] = [
    { id: id++, projectId: 1, ts: Math.floor((now - 21 * HOUR) / MINUTE) * MINUTE, kind: 'deploy', title: 'v2.4.0: checkout redesign', createdAt: iso(now - 21 * HOUR) },
    { id: id++, projectId: 1, ts: incidentStart + MINUTE, kind: 'incident', title: 'Payment gateway timeouts', createdAt: iso(incidentStart) },
    { id: id++, projectId: 1, ts: incidentStart + 9 * MINUTE, kind: 'deploy', title: 'v2.4.1: gateway failover', createdAt: iso(incidentStart + 9 * MINUTE) },
  ];
  const keys: ApiKey[] = DEMO_PROJECTS.map((p) => ({
    id: id++,
    projectId: p.id,
    label: 'Demo write key',
    prefix: `dl_live_demo_${p.profile}`.slice(0, 12),
    createdAt: created,
    lastUsedAt: iso(now),
    revokedAt: null,
  }));
  return {
    version: 1,
    createdAt: now,
    signedIn: true,
    role: 'owner',
    nextId: id,
    projects: DEMO_PROJECTS.map((p) => ({ id: p.id, name: p.name, slug: p.slug, timezone: 'UTC', createdAt: created })),
    keys,
    rules,
    alertEvents: [],
    notifications: [],
    deliveries: [],
    dashboards: [dashboard],
    annotations,
    incidents,
    bannerDismissed: false,
    replayed: false,
  };
}

export class DemoStore {
  state: DemoState;
  /** Bumped on every change (for useSyncExternalStore). */
  version = 0;
  private listeners = new Set<() => void>();

  constructor(now = Date.now()) {
    this.state = DemoStore.load() ?? seed(now);
    this.save();
  }

  private static load(): DemoState | null {
    try {
      const raw = localStorage.getItem(KEY);
      if (!raw) return null;
      const s = JSON.parse(raw) as DemoState;
      return s.version === 1 ? s : null;
    } catch {
      return null;
    }
  }

  save(): void {
    try {
      localStorage.setItem(KEY, JSON.stringify(this.state));
    } catch {
      // storage full or disabled: the demo still works for this visit
    }
    this.version++;
    for (const fn of this.listeners) fn();
  }

  update(fn: (s: DemoState) => void): void {
    fn(this.state);
    this.save();
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  id(): number {
    return this.state.nextId++;
  }

  static clear(): void {
    try {
      localStorage.removeItem(KEY);
    } catch {
      // ignore
    }
  }
}
