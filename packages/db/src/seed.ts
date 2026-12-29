import type { AlertRuleInput, DashboardInput } from '@driftline/shared';
import { apiKeyPrefix, hashApiKey, hashPassword } from './crypto.js';
import { withTransaction, type Pool } from './pool.js';

export const DEMO = {
  email: 'demo@driftline.dev',
  password: 'driftline-demo',
  name: 'Demo Analyst',
  projects: [
    {
      slug: 'acme-storefront',
      name: 'Acme Storefront',
      // Local-development keys only; real keys are generated in Settings and shown once.
      writeKey: process.env.DEMO_STOREFRONT_KEY ?? 'dl_live_demo_storefront_local_only',
    },
    {
      slug: 'nimbus-docs',
      name: 'Nimbus Docs',
      writeKey: process.env.DEMO_DOCS_KEY ?? 'dl_live_demo_docs_local_only',
    },
  ],
} as const;

const storefrontRules: AlertRuleInput[] = [
  {
    name: 'Checkout errors spike',
    metric: { type: 'event_count', event: 'checkout_error' },
    windowMinutes: 5,
    condition: { kind: 'threshold', comparator: 'gt', value: 25 },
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
    {
      type: 'funnel',
      id: 'f1',
      title: 'Checkout funnel',
      steps: ['view_product', 'add_to_cart', 'checkout_started', 'purchase'],
      span: 6,
    },
    { type: 'breakdown', id: 'b1', title: 'Top referrers', dimension: 'referrer', event: '$pageview', limit: 8, span: 6 },
  ],
};

export interface SeedResult {
  userId: number;
  projects: { id: number; slug: string; writeKey: string }[];
}

/** Idempotent: safe to run on every boot. Existing rows are left alone. */
export async function seed(pool: Pool): Promise<SeedResult> {
  const passwordHash = await hashPassword(DEMO.password);
  return withTransaction(pool, async (c) => {
    const user = await c.query<{ id: number }>(
      `INSERT INTO users (email, name, password_hash) VALUES ($1, $2, $3)
       ON CONFLICT (email) DO UPDATE SET name = EXCLUDED.name RETURNING id`,
      [DEMO.email, DEMO.name, passwordHash],
    );
    const userId = user.rows[0]!.id;
    const projects: SeedResult['projects'] = [];

    for (const p of DEMO.projects) {
      const existing = await c.query<{ id: number }>('SELECT id FROM projects WHERE slug = $1', [p.slug]);
      const isNew = existing.rowCount === 0;
      const projectId = isNew
        ? (await c.query<{ id: number }>('INSERT INTO projects (name, slug) VALUES ($1, $2) RETURNING id', [p.name, p.slug]))
            .rows[0]!.id
        : existing.rows[0]!.id;
      await c.query(
        `INSERT INTO project_members (project_id, user_id, role) VALUES ($1, $2, 'owner') ON CONFLICT DO NOTHING`,
        [projectId, userId],
      );
      await c.query(
        `INSERT INTO api_keys (project_id, label, prefix, key_hash) VALUES ($1, 'Demo write key', $2, $3)
         ON CONFLICT (key_hash) DO NOTHING`,
        [projectId, apiKeyPrefix(p.writeKey), hashApiKey(p.writeKey)],
      );
      projects.push({ id: projectId, slug: p.slug, writeKey: p.writeKey });

      if (isNew && p.slug === 'acme-storefront') {
        for (const r of storefrontRules) {
          await c.query(
            `INSERT INTO alert_rules (project_id, name, metric, window_minutes, condition, cooldown_minutes)
             VALUES ($1, $2, $3, $4, $5, $6)`,
            [projectId, r.name, r.metric, r.windowMinutes, r.condition, r.cooldownMinutes ?? 10],
          );
        }
        await c.query(
          `INSERT INTO dashboards (project_id, name, description, range, widgets, created_by)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [
            projectId,
            storefrontDashboard.name,
            storefrontDashboard.description,
            storefrontDashboard.range,
            JSON.stringify(storefrontDashboard.widgets),
            userId,
          ],
        );
      }
    }
    return { userId, projects };
  });
}
