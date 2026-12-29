import { useMemo } from 'react';
import { useSystemHealth } from '../api/hooks';
import { PageHeader } from '../components/Layout';
import { ChartLegend, SeriesTable, TimeChart, type ChartSeries } from '../components/TimeChart';
import { Card, ErrorNote, StatTile, StatusBadge } from '../components/ui';
import { duration, full, ms, num } from '../lib/format';

export function System() {
  const q = useSystemHealth();
  const h = q.data;
  const t = useMemo(() => (h?.history ?? []).map((s) => s.at), [h]);
  const throughput = useMemo<ChartSeries[]>(
    () => [
      { label: 'Ingested', values: (h?.history ?? []).map((s) => s.ingestRate), color: '--series-1' },
      { label: 'Processed', values: (h?.history ?? []).map((s) => s.processRate), color: '--series-2' },
    ],
    [h],
  );
  const lag = useMemo<ChartSeries[]>(() => [{ label: 'Consumer lag', values: (h?.history ?? []).map((s) => s.lag + s.pending), color: '--series-1', fill: true }], [h]);
  const dlq = useMemo<ChartSeries[]>(() => [{ label: 'DLQ entries', values: (h?.history ?? []).map((s) => s.dlq), color: '--series-1', fill: true }], [h]);
  const p95 = useMemo<ChartSeries[]>(() => [{ label: 'p95 query latency', values: (h?.history ?? []).map((s) => s.apiP95Ms), color: '--series-1' }], [h]);
  const lagNow = (h?.stream.lag ?? 0) + (h?.stream.pending ?? 0);
  const lagStatus = lagNow > 50_000 ? 'critical' : lagNow > 5_000 ? 'warning' : 'good';

  return (
    <>
      {import.meta.env.VITE_DEMO === '1' ? (
        <PageHeader title="System health" description="Simulated for the live demo: there is no Redis or Prometheus in your browser. Throughput follows the simulated traffic; lag, DLQ and latencies are synthetic. The full stack scrapes each service’s /metrics endpoint every 5 s.">
          <StatusBadge status="warning" label="Simulated" />
        </PageHeader>
      ) : (
        <PageHeader title="System health" description="Scraped every 5 s from each service’s Prometheus /metrics endpoint, plus live Redis stream stats." />
      )}
      <ErrorNote error={q.error} />
      <div className="services-row">
        {(h?.services ?? []).map((s) => (
          <div key={s.name} className="service-pill" title={s.error ?? s.url}>
            <StatusBadge status={s.up ? 'good' : 'critical'} label={s.up ? 'Up' : 'Down'} />
            <span className="service-name">{s.name}</span>
            {s.instances && s.instances > 1 ? <span className="muted small">×{s.instances}</span> : null}
          </div>
        ))}
        <div className="service-pill">
          <StatusBadge status={lagStatus} label={lagStatus === 'good' ? 'Keeping up' : lagStatus === 'warning' ? 'Falling behind' : 'Backlogged'} />
          <span className="service-name">pipeline</span>
        </div>
      </div>
      <div className="stat-grid system-stats">
        <StatTile label="Ingest throughput" value={`${num(h?.ingest.ratePerSec)}/s`} hint={`p95 batch ${ms(h?.ingest.p95BatchMs)}`} />
        <StatTile label="Processor throughput" value={`${num(h?.processor.ratePerSec)}/s`} hint={`p95 write ${ms(h?.processor.p95BatchMs)}`} />
        <StatTile label="Consumer lag" value={full(lagNow)} hint={`${full(h?.stream.pending)} pending ack`} />
        <StatTile label="Dead-letter queue" value={full(h?.stream.dlqLength)} hint={`${full(h?.processor.deadLetteredTotal)} since start`} />
        <StatTile
          label="p95 query latency"
          value={ms(h?.api.p95QueryMs)}
          hint={h?.api.p95QueryMs == null ? 'no analytics queries in the last minute' : `p50 ${ms(h?.api.p50QueryMs)} · last minute`}
        />
        <StatTile label="Live connections" value={full(h?.api.sseClients)} hint="SSE clients on this API" />
      </div>
      <div className="grid cols-2">
        <Card title="Throughput" subtitle="Events per second" tableView={<SeriesTable timestamps={t} series={throughput} />}>
          <ChartLegend series={throughput} />
          <TimeChart timestamps={t} series={throughput} height={220} seconds ariaLabel="Ingest and processing throughput" />
        </Card>
        <Card title="Consumer lag" subtitle="Undelivered + unacknowledged stream entries" tableView={<SeriesTable timestamps={t} series={lag} />}>
          <TimeChart timestamps={t} series={lag} height={220} seconds ariaLabel="Consumer lag" />
        </Card>
        <Card title="p95 query latency" subtitle="Analytics database time, milliseconds" tableView={<SeriesTable timestamps={t} series={p95} yFormat={ms} />}>
          <TimeChart timestamps={t} series={p95} height={220} seconds yFormat={(v) => `${Math.round(v)}`} ariaLabel="p95 query latency" />
        </Card>
        <Card title="Dead-letter queue" subtitle="Entries in dl:events:dlq" tableView={<SeriesTable timestamps={t} series={dlq} />}>
          <TimeChart timestamps={t} series={dlq} height={220} seconds ariaLabel="Dead-letter queue size" />
        </Card>
      </div>
      <div className="grid cols-2">
        <Card title="Consumer group" subtitle={`${h?.stream.consumers.length ?? 0} consumers · stream holds ${full(h?.stream.length)} entries`}>
          <table className="table compact">
            <thead>
              <tr>
                <th>Consumer</th>
                <th className="num">Pending</th>
                <th className="num">Idle</th>
              </tr>
            </thead>
            <tbody>
              {(h?.stream.consumers ?? []).map((c) => (
                <tr key={c.name}>
                  <td className="mono cell-key">{c.name}</td>
                  <td className="num">{full(c.pending)}</td>
                  <td className="num">{duration(c.idleMs / 1000)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
        <Card title="Counters" subtitle="Since each service started">
          <table className="table compact">
            <tbody>
              <tr>
                <td>Events accepted</td>
                <td className="num">{full(h?.ingest.acceptedTotal)}</td>
              </tr>
              <tr>
                <td>Events rejected (schema)</td>
                <td className="num">{full(h?.ingest.rejectedTotal)}</td>
              </tr>
              <tr>
                <td>Batches rate-limited (429)</td>
                <td className="num">{full(h?.ingest.rateLimitedTotal)}</td>
              </tr>
              <tr>
                <td>Batches shed by backpressure (503)</td>
                <td className="num">{full(h?.ingest.backpressureTotal)}</td>
              </tr>
              <tr>
                <td>Rows inserted</td>
                <td className="num">{full(h?.processor.processedTotal)}</td>
              </tr>
              <tr>
                <td>Duplicates skipped (idempotency)</td>
                <td className="num">{full(h?.processor.duplicatesTotal)}</td>
              </tr>
              <tr>
                <td>Entries reclaimed (XAUTOCLAIM)</td>
                <td className="num">{full(h?.processor.reclaimedTotal)}</td>
              </tr>
            </tbody>
          </table>
        </Card>
      </div>
    </>
  );
}
