#!/usr/bin/env node
// Ingest load test: hammers POST /v1/batch with autocannon, then waits for the
// processors to drain the stream so the end-to-end rate (HTTP → Redis Stream →
// TimescaleDB) is measured too, not just how fast the API can say 202.
//
//   node loadtest/ingest.mjs [--duration 30] [--connections 32] [--batch 100]
//
// Creates (or reuses) a "Load test" project in the demo account so demo data
// stays clean. Run the stack with the per-project and per-IP limits raised:
//   INGEST_RATE_LIMIT_PER_SEC=1000000 INGEST_REQUESTS_PER_MIN_PER_IP=10000000 docker compose up -d
import autocannon from 'autocannon';
import { writeFileSync, mkdirSync } from 'node:fs';
import { cpus, totalmem } from 'node:os';
import { parseArgs } from 'node:util';

const { values: a } = parseArgs({
  options: {
    duration: { type: 'string', default: '30' },
    connections: { type: 'string', default: '32' },
    batch: { type: 'string', default: '100' },
    'ingest-url': { type: 'string', default: process.env.INGEST_URL ?? 'http://localhost:8400' },
    'api-url': { type: 'string', default: process.env.API_URL ?? 'http://localhost:8401' },
  },
});
const API = a['api-url'];
const batchSize = Number(a.batch);

async function login() {
  const res = await fetch(`${API}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'demo@driftline.dev', password: 'driftline-demo' }),
  });
  if (!res.ok) throw new Error(`login failed: ${res.status}`);
  const cookie = res.headers.get('set-cookie').split(';')[0];
  return { cookie, me: await res.json() };
}

async function api(cookie, path, init = {}) {
  const res = await fetch(`${API}/api${path}`, {
    ...init,
    headers: { cookie, ...(init.body ? { 'content-type': 'application/json' } : {}) },
  });
  if (!res.ok) throw new Error(`${path}: ${res.status} ${await res.text()}`);
  return res.json();
}

const { cookie, me } = await login();
let project = me.projects.find((p) => p.name === 'Load test');
project ??= (await api(cookie, '/projects', { method: 'POST', body: JSON.stringify({ name: 'Load test' }) })).project;
const { plaintext: key } = await api(cookie, `/projects/${project.id}/keys`, {
  method: 'POST',
  body: JSON.stringify({ label: `loadtest ${new Date().toISOString()}` }),
});

// Realistic-looking events; the server assigns message ids and enriches UA/referrer.
const PATHS = ['/', '/pricing', '/products', '/products/aurora-desk-lamp', '/cart', '/checkout', '/blog/launch'];
const EVENTS = ['$pageview', '$pageview', '$pageview', 'view_product', 'add_to_cart', 'search', 'signup'];
const body = JSON.stringify({
  batch: Array.from({ length: batchSize }, (_, i) => ({
    type: EVENTS[i % EVENTS.length] === '$pageview' ? 'page' : 'track',
    event: EVENTS[i % EVENTS.length] === '$pageview' ? undefined : EVENTS[i % EVENTS.length],
    anonymousId: `lt_${i % 37}`,
    sessionId: `lts_${i % 37}`,
    properties: { plan: i % 3 ? 'free' : 'pro', value: i },
    context: {
      page: { url: `https://shop.example${PATHS[i % PATHS.length]}`, referrer: i % 4 ? 'https://www.google.com/' : '' },
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36',
    },
  })),
});

const before = await api(cookie, '/system/health');
console.log(`ingest load: ${a.connections} connections × ${a.duration}s, ${batchSize} events/request (${(body.length / 1024).toFixed(1)} KiB)`);
const startedAt = Date.now();
const result = await autocannon({
  url: `${a['ingest-url']}/v1/batch`,
  method: 'POST',
  headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
  body,
  connections: Number(a.connections),
  duration: Number(a.duration),
});
const ingestEnd = Date.now();

const accepted = result['2xx'] * batchSize;
console.log('waiting for processors to drain the stream…');
let health;
for (;;) {
  health = await api(cookie, '/system/health');
  if (health.stream.lag === 0 && health.stream.pending === 0) break;
  if (Date.now() - ingestEnd > 10 * 60_000) throw new Error('stream did not drain in 10 minutes');
  await new Promise((r) => setTimeout(r, 250));
}
const drainedAt = Date.now();
const inserted = health.processor.processedTotal - before.processor.processedTotal;

const summary = {
  at: new Date().toISOString(),
  machine: { cpus: cpus()[0]?.model, cores: cpus().length, ramGiB: Math.round(totalmem() / 2 ** 30) },
  config: { connections: Number(a.connections), durationS: Number(a.duration), batchSize, processors: health.stream.consumers.length },
  http: {
    requests: result.requests.total,
    requestsPerSec: Math.round(result.requests.average),
    latencyMs: { p50: result.latency.p50, p90: result.latency.p90, p99: result.latency.p99, max: result.latency.max },
    status: { '2xx': result['2xx'], non2xx: result.non2xx, errors: result.errors, timeouts: result.timeouts },
  },
  events: {
    accepted,
    acceptedPerSec: Math.round(accepted / ((ingestEnd - startedAt) / 1000)),
    insertedByProcessors: inserted,
    endToEndPerSec: Math.round(inserted / ((drainedAt - startedAt) / 1000)),
    drainAfterLoadS: Number(((drainedAt - ingestEnd) / 1000).toFixed(1)),
  },
};
console.log(JSON.stringify(summary, null, 2));
mkdirSync(new URL('./results/', import.meta.url), { recursive: true });
writeFileSync(new URL(`./results/ingest-${Date.now()}.json`, import.meta.url), JSON.stringify({ ...summary, raw: result }, null, 2));
