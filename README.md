# Driftline

**Real-time product analytics on Redis Streams and TimescaleDB.** Driftline ingests batches of web and app events over HTTP, pushes them through a horizontally scalable stream-processing pipeline, keeps continuous rollups in TimescaleDB, and serves live dashboards with funnels, retention cohorts, session replay timelines and alerting.

![Driftline overview: live counters pushed over SSE, period-over-period stats, and 24 hours of traffic against the previous period](docs/screenshots/overview.png)

[![CI](https://github.com/neerajSharma94/streaming-analytics-dashboard/actions/workflows/ci.yml/badge.svg)](https://github.com/neerajSharma94/streaming-analytics-dashboard/actions/workflows/ci.yml) [![Live demo](https://img.shields.io/badge/live_demo-GitHub_Pages-1f6feb)](https://neerajsharma94.github.io/streaming-analytics-dashboard/)

**[Try the live demo](https://neerajsharma94.github.io/streaming-analytics-dashboard/)**: the real UI with simulated traffic, running entirely in your browser. No sign-up, nothing to install. [What the demo simulates](#live-demo).

TypeScript (strict) monorepo · Fastify 5 · Redis 8 Streams · TimescaleDB 2.32 (PostgreSQL 17) · React 19 + Vite 8 · uPlot · Web Workers · Playwright

## Features

**Pipeline**
- **Batch ingestion API** (`POST /v1/batch`): zod-validated events, per-event rejections in a `202` response, API keys per project (only hashes stored), a per-project token bucket in Redis (Lua, cost = events), a per-IP request limit, and **backpressure**: when consumer lag or Redis memory crosses a high watermark, ingest sheds load with `503 Retry-After` until it falls below a low watermark (hysteresis).
- **Stream processors**: Redis Streams consumer groups. Add processors to scale out. Delivery is at-least-once, writes are idempotent, failed entries are reclaimed with `XAUTOCLAIM`, poison messages go to a dead-letter stream, and the stream is trimmed only behind the slowest consumer.
- **TimescaleDB storage**: an events hypertable (1-day chunks, compression after 7 days, 120-day retention), real-time continuous aggregates per minute and hour (the hourly one built hierarchically from the minute one) plus hourly page, referrer and audience rollups, and a sessions rollup kept in the same transaction as the raw insert.
- **Live fan-out**: processors publish deltas over Redis pub/sub. Each API instance holds a single subscription and pushes one coalesced Server-Sent Events message per second to each browser.

**Analytics UI**
- **Live overview**: people active in the last 5 minutes, events per second and top events, all pushed over SSE, plus period-over-period stats, a traffic chart you can drag to zoom (with the previous period overlaid), and top pages, referrers, countries, devices and browsers.
- **Breakdowns** by page, referrer, country, device, browser, OS or event. A virtualized table handles up to 10k rows, sorting and filtering run in a Web Worker, and clicking a row charts it.
- **Funnel builder**: ordered steps with a conversion window, drop-off between steps and median time to convert.
- **Retention cohort heatmap**: daily or weekly cohorts, "first did X / came back and did Y", computed off the main thread.
- **Event explorer** with keyset-paginated infinite scroll, a **live tail** toggle and **CSV export** streamed page by page.
- **Sessions** list with a **session replay timeline**: a scrubber at 1×/4×/16× that steps through every page and event.
- **Alerts**: threshold and **z-score anomaly** rules over a rolling window, a live preview chart while you edit a rule, history, in-app notifications (bell + toast) and **signed webhooks** with retries.
- **Saved dashboards** (KPI, time series, breakdown, funnel and live panels) with **shareable read-only links**.
- **Annotation markers** for deploys and incidents on every time-series chart.
- **System health**: ingest and processing throughput, consumer lag, DLQ size, p95 query latency and per-consumer pending counts. The numbers come from the services' real Prometheus `/metrics` endpoints and Redis stream stats.
- Multiple projects, light and dark themes (dark mode has its own palette, not an inverted one), a mobile layout, and a table view for every chart.

**Traffic generator**: simulated sessions with Markov page flows, a conversion funnel, sign-ups and identify calls, returning users (so retention is meaningful), a diurnal traffic curve, and incidents (`spike`, `errors`, `outage`) you can trigger over HTTP. It feeds the demo, the e2e tests and the backfill.

| | |
|---|---|
| ![Funnels](docs/screenshots/funnels.png) | ![Retention](docs/screenshots/retention.png) |
| ![Alerts](docs/screenshots/alerts.png) | ![System health under load](docs/screenshots/system.png) |
| ![Event explorer with live tail](docs/screenshots/explorer.png) | ![Saved dashboard](docs/screenshots/dashboards.png) |
| ![Overview, dark theme](docs/screenshots/overview-dark.png) | ![Breakdowns](docs/screenshots/breakdowns.png) |

## Architecture

```mermaid
flowchart LR
  subgraph clients[Clients]
    SDK[Apps / SDKs]
    GEN[Traffic generator]
  end
  SDK & GEN -->|POST /v1/batch| ING[ingest<br/>Fastify · zod · API keys<br/>token bucket · backpressure]
  ING -->|XADD| STREAM[(Redis Stream<br/>dl:events)]
  STREAM -->|XREADGROUP<br/>consumer group| P1[processor 1]
  STREAM --> P2[processor 2]
  P1 & P2 -->|XAUTOCLAIM stale entries| STREAM
  P1 & P2 -->|poison / max deliveries| DLQ[(dl:events:dlq)]
  P1 & P2 -->|INSERT … ON CONFLICT DO NOTHING<br/>+ sessions upsert, one tx| TS[(TimescaleDB<br/>events hypertable<br/>continuous aggregates)]
  P1 & P2 -->|live counters + PUBLISH| PUB((Redis pub/sub))
  TS --> API[api<br/>Fastify · JWT cookie<br/>queries · response cache]
  PUB -->|PSUBSCRIBE| API
  API -->|REST + Server-Sent Events| WEB[web<br/>React 19 · uPlot · Web Worker]
  TS --> AL[alerts<br/>leader lease · rule engine]
  AL -->|notifications + PUBLISH| PUB
  AL -->|outbox, HMAC-signed, retries| HOOK[Webhooks]
  ING & P1 & P2 & AL -.->|/metrics| API
```

| Service | Port | What it does |
|---|---|---|
| `apps/ingest` | 8400 (metrics 9400) | Validation, auth, rate limiting, backpressure, `XADD` |
| `apps/processor` ×2 | metrics 9401 | Consumer group, idempotent writes, reclaim, DLQ, trimming, live counters |
| `apps/api` | 8401 (metrics 9402) | Query API, auth, SSE hub, system-health scraper, migrations entrypoint |
| `apps/alerts` | metrics 9403 | Scheduled rule evaluation (one leader), notifications, webhook dispatcher |
| `apps/web` | 3400 | React dashboard (nginx in Docker, proxies `/api` with SSE buffering off) |
| `apps/generator` | control 9405 | Traffic simulator: backfill + live + incidents |
| `packages/shared` | | Event schemas, stream encoding, rule engine, analytics math, Prometheus parser |
| `packages/db` | | Migrations, pool, seed, rule-window queries, test helpers |
| `packages/node-kit` | | Env, logging, metrics server, Redis clients, graceful shutdown |

## Design decisions

**Delivery semantics: at-least-once with idempotent writes.** A processor `XACK`s only after the database transaction commits. A crash anywhere before that leaves the entry in the consumer group's pending list, and another processor reclaims it with `XAUTOCLAIM` once it has been idle for 30 s. Each reclaim raises the delivery count. After 5 deliveries an entry goes to the dead-letter stream with the last error attached, so a bad entry can't loop forever. Entries that don't even decode (poison messages) go straight to the DLQ. When a batch fails with a data error (SQLSTATE class 22/23), it's retried row by row: the good rows still land and only the offending row is dead-lettered. Connection errors fail the whole batch, which gets redelivered.

**Idempotency keys.** Every event carries a `messageId`. Clients should send a stable one so retries dedupe end to end; ingest generates one if it's missing. The hypertable has a unique index on `(project_id, message_id, ts)`, and a unique index on a hypertable must include the partitioning column. That works because `ts` is resolved once at ingest and travels inside the stream entry, so a redelivered entry always carries the same key. Inserts are `INSERT … SELECT FROM unnest(…) ON CONFLICT DO NOTHING RETURNING`. Only the rows actually returned feed the sessions rollup, the live counters and the pub/sub deltas, so a redelivery never double-counts anywhere. The integration tests crash a consumer mid-batch, reclaim its entries and assert exact row counts.

**Continuous aggregates vs. on-the-fly queries.** Counts over long ranges read real-time continuous aggregates (`events_1m`, a hierarchical `events_1h`, and hourly page, referrer and audience rollups). Real-time mode unions the materialized buckets with raw rows above the watermark, so the newest minute is never missing. The refresh policies use `start_offset => NULL` so late and backfilled data is re-materialized too. Distinct counts can't be summed across buckets, so unique users, filtered series and short ranges (≤ 6 h breakdowns) go to raw rows. The API picks the source per request and reports it in the response (`"source": "events_1h"`). Retention reads the sessions rollup, which has about 10× fewer rows than raw events. Funnels do one index range scan over just the funnel's events, then hash-join the steps. Probing per user would decompress a whole compressed segment on every probe, and the planner can't estimate CTE row counts, so the funnel query turns off nested loops for itself only (`SET LOCAL`). That change made 7-day funnels about 20× faster.

**Backpressure, not unbounded buffering.** Redis runs `noeviction` with AOF, because the stream is the durable queue and evicting from it would lose data. Ingest watches consumer-group lag (reported by `XINFO GROUPS`), Redis memory and its own in-flight requests. Above the high watermark (250k lagging entries, or 85% of `maxmemory`) it answers `503` with `Retry-After` until lag falls below the low watermark (100k). That keeps it from flapping, and the generator and SDK-style senders back off on it. Rate limits are separate and answer `429`. Processors trim the stream every 2 s to `MINID` = min(oldest pending, last delivered), with `LIMIT 0` so a trim pass is never truncated. Without `LIMIT 0`, a 3M-event backfill once pushed Redis to the backpressure threshold.

**Live updates that scale with viewers, not events.** Processors do the counting: a per-second `INCR`, a per-minute HyperLogLog of active users, and per-minute event-name hashes. Each API instance holds one `PSUBSCRIBE`, computes one snapshot per project per second, and coalesces tail events between ticks. A 30k events/s project still sends each browser one small message per second. Clients that stop reading (over 1 MB buffered) are dropped.

**Alerting.** Rules run in a pure engine (`packages/shared/src/rules.ts`) with unit-tested threshold, z-score and cooldown state machines. The windows end at the last complete minute, so a minute that's still filling up never looks like a drop. A Redis lease (`SET NX PX` plus a compare-and-renew Lua script) means only one alerts instance evaluates at a time. A state change, its history row, the in-app notification and the webhook outbox row are written in one transaction. The dispatcher claims outbox rows with `FOR UPDATE SKIP LOCKED`, signs payloads (`x-driftline-signature: t=…,v1=HMAC-SHA256`), and retries with exponential backoff and jitter.

**Security basics.** Sessions are HS256 JWTs in an `httpOnly`, `SameSite=Lax` cookie. Mutations must be `application/json`, which a cross-site form can't send without a CORS preflight, so that closes CSRF. Share links only open aggregate routes: raw events, sessions and CSV export never accept a share token. API keys are stored as SHA-256 hashes and passwords with scrypt. The webhook dispatcher refuses private addresses unless `ALLOW_PRIVATE_WEBHOOKS` is set (it is on by default for the local demo).

## Measured performance

Everything below was measured on **one laptop**: an Apple M5 MacBook Air (10 cores, 16 GB RAM) running Docker Desktop with an **8 GB memory limit that is shared with other workloads** on the laptop. The machine was not isolated for benchmarking. The full stack ran in Docker Compose: 1 ingest, 2 processors, 1 API, TimescaleDB capped at **1 GB** of RAM and Redis at 384 MB. Treat these as numbers for a modest single-node setup, not a tuned cluster. Load came from `loadtest/ingest.mjs` ([autocannon](https://github.com/mcollina/autocannon), 100 events per request, 32 KiB bodies) on the same machine, with the per-project rate limit raised. "End-to-end" means events committed to TimescaleDB per second, from the first request until the stream had fully drained.

| Run | Connections × duration | Accepted (HTTP 202) | End-to-end into TimescaleDB | Request latency p50 / p99 * | Requests shed with 503 |
|---|---|---|---|---|---|
| A | 2 × 30 s | 30,653 events/s | 26,442 events/s | 1 / 8 ms | 12,530 of 21,731 |
| B | 4 × 30 s | 36,756 events/s | 32,577 events/s | 7 / 16 ms | 6,728 of 17,763 |
| C | 32 × 30 s | 34,812 events/s | 15,772 events/s | 14 / 90 ms | 15,335 of 25,795 |
| D | 8 × 25 s | 17,036 events/s | 12,838 events/s | 2 / 22 ms | 44,281 of 48,543 |
| E | 16 × 60 s | 16,973 events/s | 13,786 events/s | 5 / 43 ms | 105,513 of 115,703 |

\* autocannon's latency covers every response, including the fast `503`s.

What the runs show:
- **Ingest accepts ~31-37k events/s** in short bursts. The bottleneck is **TimescaleDB inserts**: in run D TimescaleDB sat at ~146% CPU while the processors were mostly waiting on it (15-29% CPU each).
- Over longer runs, with the hypertable already holding several million rows, the two processors **sustain ~13-16k events/s end to end**. The short runs reach 26-33k/s. In every run the ingest rate outpaced the processors, and **backpressure did what it's designed to do**: lag peaked around the 250k high watermark, ingest returned `503 Retry-After` until lag fell below 100k, and nothing was lost (`insertedByProcessors` matched `accepted` in every run). The system-health screenshot above was taken during a similar run and shows that sawtooth.
- No tuning was done for these numbers. `synchronous_commit` stays on because the processors `XACK` only after commit.

**Query latency** (`loadtest/queries.mjs`, 20 sequential runs each, response cache bypassed). The demo project holds 3.1M events over 30 days (4.1M across both demo projects), and 5M+ more sat in the load-test project in the same hypertable:

| Query | p50 | p95 |
|---|---|---|
| Time series, 24 h, 5-min buckets + previous period (continuous aggregate) | 5 ms | 6 ms |
| Time series, 30 days, hourly (hierarchical aggregate) | 8 ms | 9 ms |
| Event explorer page (100 rows, keyset) | 11 ms | 12 ms |
| Overview stats, 24 h vs previous 24 h | 29 ms | 37 ms |
| Breakdown by page, 24 h (raw) | 136 ms | 143 ms |
| Funnel, 4 steps, 7 days | 361 ms | 406 ms |
| Unique users, 7 days (raw distinct count) | 810 ms | 831 ms |
| Breakdown by referrer, 7 days (rollup + distinct users) | 1,045 ms | 1,078 ms |
| Retention, 30 daily cohorts | 1,960 ms | 2,030 ms |

Distinct counts over long ranges are the slow path, because exact distinct counts can't be pre-aggregated. Approximate distinct counts (HyperLogLog in a continuous aggregate) would fix that, but they need the TimescaleDB Toolkit extension, which the stock image doesn't ship.

Reproduce:

```bash
INGEST_RATE_LIMIT_PER_SEC=1000000 INGEST_REQUESTS_PER_MIN_PER_IP=100000000 docker compose up -d --wait
node loadtest/ingest.mjs --connections 4 --duration 30
node loadtest/queries.mjs --runs 20
```

## Live demo

**[https://neerajsharma94.github.io/streaming-analytics-dashboard/](https://neerajsharma94.github.io/streaming-analytics-dashboard/)**

This is the real web app built with a separate demo flag (`npm run build:demo -w @driftline/web`), with the backend replaced by a mock that runs in your browser. You are signed in as the demo analyst straight away. The **Demo controls** button at the bottom of the page switches between the owner and viewer roles, triggers an incident (a traffic spike, checkout errors or an outage) and resets your changes. The normal build and the Docker stack do not include any of this code.

### What the demo simulates

Real, the same code as the full stack:
- **The UI.** Every screen, chart, hook and Web Worker is the same code; demo mode only changes a few labels, such as "Simulated" on System health. Only `fetch` and `EventSource` are swapped for an in-browser adapter that answers the same API routes with the same response shapes and role checks (a viewer gets `403` on writes). Live numbers arrive once a second through the same client code the SSE stream uses.
- **The traffic.** Sessions come from the traffic generator in `apps/generator` (page flows, the checkout funnel, returning users, the daily curve, incidents). Live events pass through the same zod schema and enrichment as ingest (`packages/shared`).
- **The alert logic.** Threshold and z-score rules are evaluated with the shared rule engine and state machine, every 10 seconds instead of 30. Triggering an incident makes the matching rule fire, with a toast and a history entry.

Simulated:
- **No servers.** There is no Redis, TimescaleDB or Node service. A Web Worker generates the traffic and answers queries from in-memory arrays.
- **History.** Raw events (event explorer, sessions, live tail, breakdowns) cover the last 24 hours plus whatever arrives while the page is open. Older time series and breakdowns use per-minute and per-hour counts synthesised from the same traffic model. Funnels and retention over more than 24 hours run on a 1-in-10 sample of users, scaled up, so they are estimates.
- **System health.** The ingest rate follows the simulated traffic, but consumer lag, pending counts, DLQ size and query latency are made up. The page is labelled "Simulated".
- **Side effects.** Webhooks are not sent (deliveries are recorded as simulated), and API keys you create cannot send events. With no server to look links up, a share link carries the dashboard itself: it opens in any browser, but shows the dashboard as it was when shared, and revoking it only works in your browser.
- **Persistence.** Your changes (alert rules, dashboards, share links, annotations, keys, role) are saved in `localStorage`. The traffic is regenerated on each visit, so the history differs from one visit to the next. "Reset demo data" puts everything back to the defaults.

To see the real pipeline, run the full stack below.

## Quick start

Requirements: Docker with Compose, and Node 24 (only for the generator, tests and load tests outside Docker).

```bash
git clone https://github.com/neerajSharma94/streaming-analytics-dashboard.git
cd streaming-analytics-dashboard

# Build and start everything (TimescaleDB, Redis, migrations + demo seed, ingest, 2 processors, api, alerts, web)
docker compose up -d --build --wait

# Demo traffic: backfills 7 days of history (~1M events, a few minutes), then streams live
docker compose --profile demo up -d generator
```

Open **http://localhost:3400** and sign in with the demo account (already filled in):

| Email | Password |
|---|---|
| `demo@driftline.dev` | `driftline-demo` |

Try an incident: `curl -X POST "localhost:9405/incident?type=errors&seconds=300"` makes the "Checkout errors spike" alert fire within a few minutes. Use `type=spike` or `type=outage` for the anomaly rule. Send your own events with the curl snippet on the Settings page.

Stop with `docker compose --profile demo down` (add `-v` to delete the data).

### Local development

```bash
npm ci
cp .env.example .env
npm run infra:up                 # TimescaleDB on 5436, Redis on 6382
npm run migrate && npm run seed
npx tsx --env-file=.env apps/ingest/src/index.ts      # repeat for processor, api, alerts
npm run dev -w @driftline/web    # http://localhost:3400 (proxies /api to :8401)
npm run generate -- --backfill-days 7 --rate 2
```

## Testing

| Suite | Count | What it covers |
|---|---|---|
| Unit (Vitest) | 92 | Event schema validation and enrichment, time bucketing, statistics (mean, z-score, percentiles), Prometheus parsing and histogram quantiles, funnel/retention math, the alert rule engine and state machine, webhook signing and backoff, ingest backpressure hysteresis, the traffic simulator |
| Component (Vitest + Testing Library + MSW) | 18 | Worker tasks (sort/filter, CSV escaping, LTTB downsampling, retention matrix), UI primitives, the funnel builder and login flows against mocked API responses |
| Integration (real Redis + TimescaleDB) | 54 | Consumer groups: crash, reclaim, redelivery count, DLQ, idempotency, data-error isolation, trimming. Continuous-aggregate correctness against raw counts. Ingest auth, validation, rate limiting and backpressure. Alert evaluation, cooldowns and webhook retries. API: auth, roles, share-link scoping, exact time series, breakdown, funnel, retention and pagination results, CSV export, SSE fan-out |
| End-to-end (Playwright) | 5 | Live counters update while the generator sends traffic; live tail; create an alert rule and watch it fire; every screen renders; share link opens read-only without a session |
| Demo smoke (Playwright) | 4 | The static GitHub Pages build under its base path: automatic sign-in, every screen with no console errors, deep-link reload, persistence, role switch, reset, a triggered incident firing an alert, and a share link opening in another browser |

```bash
npm run lint && npm run typecheck
npm run test:unit
npm run infra:up && npm run test:integration   # uses database driftline_test and Redis db 1
docker compose up -d --wait && npm run test:e2e  # PW_CHANNEL=chrome to use installed Chrome
npm run build:demo -w @driftline/web && npm run test:demo   # static demo, served by vite preview on :3401
```

CI (GitHub Actions) runs lint, typecheck, unit and component tests, and the build, then the integration tests against TimescaleDB and Redis service containers. A third job builds every Docker image, starts the full Compose stack and runs the Playwright suite against it. A fourth builds the static demo and runs its smoke test. On every push to `main`, the Pages workflow builds the demo, runs the same smoke test and deploys it to GitHub Pages.

## Project layout

```
apps/
  ingest/      processor/   api/   alerts/   generator/   web/ (src/demo: in-browser backend for the live demo)
packages/
  shared/      db/ (migrations/)   node-kit/
docker/        Dockerfiles + nginx config
e2e/           Playwright specs
loadtest/      autocannon ingest test, query latency benchmark
scripts/       service bundler (esbuild), screenshot script
```

## License

MIT © 2026 Neeraj Sharma
