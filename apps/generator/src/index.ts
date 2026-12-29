import { createServer } from 'node:http';
import { parseArgs } from 'node:util';
import { runBackfill, runRealtime, type Target } from './drivers.js';
import { PROFILES } from './model.js';
import { Rng } from './random.js';
import { Sender } from './sender.js';
import { Simulator, type Incident } from './sim.js';

const { values: args } = parseArgs({
  options: {
    'ingest-url': { type: 'string', default: process.env.INGEST_URL ?? 'http://localhost:8400' },
    'storefront-key': { type: 'string', default: process.env.DEMO_STOREFRONT_KEY ?? 'dl_live_demo_storefront_local_only' },
    'docs-key': { type: 'string', default: process.env.DEMO_DOCS_KEY ?? 'dl_live_demo_docs_local_only' },
    profiles: { type: 'string', default: 'storefront,docs' },
    rate: { type: 'string', default: process.env.GENERATOR_RATE ?? '2' },
    'backfill-days': { type: 'string', default: process.env.GENERATOR_BACKFILL_DAYS ?? '0' },
    // Defaults to the live rate so history and live traffic line up on one chart.
    'backfill-rate': { type: 'string', default: process.env.GENERATOR_BACKFILL_RATE },
    duration: { type: 'string' },
    batch: { type: 'string', default: '100' },
    concurrency: { type: 'string', default: '8' },
    seed: { type: 'string' },
    incident: { type: 'string', multiple: true },
    'control-port': { type: 'string', default: process.env.GENERATOR_CONTROL_PORT ?? '9405' },
    quiet: { type: 'boolean', default: false },
  },
});

const rng = new Rng(args.seed ? Number(args.seed) : Date.now());
const rate = Number(args.rate);
const profiles = args.profiles!.split(',').filter((p): p is keyof typeof PROFILES => p in PROFILES);
const keys: Record<keyof typeof PROFILES, string> = { storefront: args['storefront-key']!, docs: args['docs-key']! };
// The storefront gets most of the traffic; docs about a third of it.
const share: Record<keyof typeof PROFILES, number> = { storefront: 1, docs: 0.35 };
const targets: Target[] = profiles.map((p) => ({ key: keys[p], sim: new Simulator(PROFILES[p], rng), rate: rate * share[p] }));
const sender = new Sender(`${args['ingest-url']}/v1/batch`, { batchSize: Number(args.batch), concurrency: Number(args.concurrency) });

function startIncident(spec: string): Incident | null {
  // type[:seconds[:factor]], e.g. spike:120:4, errors:300, outage:60
  const [type, secs = '120', factor = '4'] = spec.split(':');
  if (type !== 'spike' && type !== 'errors' && type !== 'outage') return null;
  const incident: Incident = { type, until: Date.now() + Number(secs) * 1000, factor: Number(factor) };
  for (const t of targets) if (t.sim.profile.name === 'storefront' || type === 'spike') t.sim.incident = incident;
  console.warn(`[generator] incident: ${type} for ${secs}s${type === 'spike' ? ` (x${factor})` : ''}`);
  return incident;
}

const log = (msg: string) => {
  if (!args.quiet) console.warn(`[generator] ${msg}`);
};

// Control endpoint: inject incidents at runtime (used by the demo and e2e tests).
const control = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  if (req.method === 'POST' && url.pathname === '/incident') {
    const spec = `${url.searchParams.get('type') ?? 'spike'}:${url.searchParams.get('seconds') ?? '120'}:${url.searchParams.get('factor') ?? '4'}`;
    const incident = startIncident(spec);
    res.writeHead(incident ? 200 : 400, { 'content-type': 'application/json' });
    res.end(JSON.stringify(incident ?? { error: 'type must be spike | errors | outage' }));
    return;
  }
  if (url.pathname === '/status') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ rate, profiles, stats: sender.stats, incident: targets[0]?.sim.incident ?? null }));
    return;
  }
  res.writeHead(404).end();
});
control.on('error', (err) => console.error(`[generator] control port unavailable: ${err.message}`));
control.listen(Number(args['control-port']), '0.0.0.0');

const backfillDays = Number(args['backfill-days']);
if (backfillDays > 0) {
  const to = Date.now();
  const from = to - backfillDays * 86_400_000;
  log(`backfilling ${backfillDays} days at ~${args['backfill-rate'] ?? rate} events/s per project (peak)...`);
  const started = Date.now();
  const n = await runBackfill(
    targets.map((t) => ({ ...t, backfillRate: Number(args['backfill-rate'] ?? rate) * share[t.sim.profile.name] })),
    sender,
    rng,
    from,
    to,
    (f) => log(`backfill ${(f * 100).toFixed(0)}% (${sender.stats.accepted.toLocaleString()} accepted)`),
  );
  const secs = (Date.now() - started) / 1000;
  log(`backfill done: ${n.toLocaleString()} events in ${secs.toFixed(1)}s (${Math.round(n / secs).toLocaleString()} events/s)`);
}

for (const spec of args.incident ?? []) startIncident(spec);

const until = args.duration ? Date.now() + Number(args.duration) * 1000 : undefined;
if (rate > 0 && (until === undefined || until > Date.now())) {
  log(`streaming live traffic: peak ${rate} events/s across ${profiles.join(', ')}${until ? ` for ${args.duration}s` : ''}`);
  let last = { at: Date.now(), accepted: 0 };
  const statsTimer = setInterval(() => {
    const now = Date.now();
    const s = sender.stats;
    const r = ((s.accepted - last.accepted) * 1000) / (now - last.at);
    last = { at: now, accepted: s.accepted };
    log(`${r.toFixed(1)} events/s accepted | total ${s.accepted.toLocaleString()} | throttled ${s.throttled} | retries ${s.retries}`);
  }, 10_000);
  const rt = runRealtime(targets, sender, rng, { ...(until !== undefined ? { until } : {}) });
  const stop = () => rt.stop();
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  await rt.done;
  clearInterval(statsTimer);
}

await sender.drain();
sender.close();
control.close();
log(`done: ${sender.stats.accepted.toLocaleString()} accepted, ${sender.stats.rejected} rejected, ${sender.stats.failedBatches} failed batches`);
