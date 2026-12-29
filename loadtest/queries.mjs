#!/usr/bin/env node
// Query latency benchmark: runs each dashboard query N times against the API
// and reports client-observed p50/p95. Each run nudges `to` by a millisecond so
// the Redis response cache never answers: these are real database round trips.
//
//   node loadtest/queries.mjs [--runs 20] [--project <id>]
import { writeFileSync, mkdirSync } from 'node:fs';
import { parseArgs } from 'node:util';

const { values: a } = parseArgs({
  options: {
    runs: { type: 'string', default: '20' },
    project: { type: 'string' },
    'api-url': { type: 'string', default: process.env.API_URL ?? 'http://localhost:8401' },
  },
});
const API = a['api-url'];
const runs = Number(a.runs);

const login = await fetch(`${API}/api/auth/login`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ email: 'demo@driftline.dev', password: 'driftline-demo' }),
});
const cookie = login.headers.get('set-cookie').split(';')[0];
const me = await login.json();
const pid = Number(a.project ?? me.projects[0].id);

const H = 3_600_000;
const D = 24 * H;
const qs = (o) => new URLSearchParams(Object.entries(o).filter(([, v]) => v !== undefined)).toString();
const QUERIES = [
  ['overview (24h, vs previous 24h)', (to) => ({ path: `/overview?${qs({ from: to - D, to })}` })],
  ['time series 24h (5m buckets, CAGG)', (to) => ({ path: `/timeseries?${qs({ from: to - D, to, events: '$pageview', compare: 1 })}` })],
  ['time series 30d (1h buckets, CAGG)', (to) => ({ path: `/timeseries?${qs({ from: to - 30 * D, to })}` })],
  ['unique users 7d (raw)', (to) => ({ path: `/timeseries?${qs({ from: to - 7 * D, to, metric: 'users' })}` })],
  ['breakdown by page 24h', (to) => ({ path: `/breakdown?${qs({ from: to - D, to, dimension: 'path', event: '$pageview', limit: 100 })}` })],
  ['breakdown by referrer 7d (rollup)', (to) => ({ path: `/breakdown?${qs({ from: to - 7 * D, to, dimension: 'referrer', limit: 100 })}` })],
  ['funnel 4 steps 7d', (to) => ({ path: '/funnel', body: { from: to - 7 * D, to, steps: ['view_product', 'add_to_cart', 'checkout_started', 'purchase'], windowMinutes: 60 } })],
  ['retention 30d daily cohorts', (to) => ({ path: `/retention?${qs({ from: to - 30 * D, to, period: 'day' })}` })],
  ['event explorer page (100 rows)', (to) => ({ path: `/events?${qs({ from: to - H, to, limit: 100 })}` })],
];

const pct = (xs, p) => {
  const s = [...xs].sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)];
};

const results = [];
for (const [name, make] of QUERIES) {
  const times = [];
  for (let i = 0; i < runs; i++) {
    const { path, body } = make(Date.now() - i);
    const t = performance.now();
    const res = await fetch(`${API}/api/projects/${pid}${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { cookie, ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    await res.arrayBuffer();
    if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`);
    times.push(performance.now() - t);
  }
  const row = { query: name, p50: Math.round(pct(times, 50)), p95: Math.round(pct(times, 95)), max: Math.round(Math.max(...times)) };
  results.push(row);
  console.log(`${name.padEnd(38)} p50 ${String(row.p50).padStart(5)} ms   p95 ${String(row.p95).padStart(5)} ms`);
}
const events = await (await fetch(`${API}/api/projects/${pid}/overview?${qs({ from: Date.now() - 30 * D, to: Date.now() })}`, { headers: { cookie } })).json();
mkdirSync(new URL('./results/', import.meta.url), { recursive: true });
writeFileSync(
  new URL(`./results/queries-${Date.now()}.json`, import.meta.url),
  JSON.stringify({ at: new Date().toISOString(), project: pid, runs, eventsLast30d: events.current?.events, results }, null, 2),
);
