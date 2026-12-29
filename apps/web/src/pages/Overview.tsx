import { useMemo, useState } from 'react';
import { useParams } from 'react-router';
import { useAnnotations, useBreakdown, useOverview, useTimeseries } from '../api/hooks';
import { PageHeader } from '../components/Layout';
import { ChartLegend, SeriesTable, TimeChart, type ChartSeries } from '../components/TimeChart';
import { TimeRangePicker } from '../components/TimeRangePicker';
import { BarList, Card, ErrorNote, Segmented, StatTile } from '../components/ui';
import { useLive } from '../live/LiveProvider';
import { capitalize, countryName, duration, eventLabel, flag, full, num, pct } from '../lib/format';
import { useTimeRange } from '../lib/time';

type Metric = 'pageviews' | 'visitors' | 'sessions' | 'events';
const METRICS = [
  { value: 'pageviews', label: 'Pageviews' },
  { value: 'visitors', label: 'Visitors' },
  { value: 'sessions', label: 'Sessions' },
  { value: 'events', label: 'All events' },
] as const;

export function LivePanel() {
  const { snapshot, connected } = useLive();
  const now = snapshot?.at ?? Date.now();
  const timestamps = useMemo(() => Array.from({ length: 60 }, (_, i) => (Math.floor(now / 1000) - 60 + i) * 1000), [now]);
  const series = useMemo<ChartSeries[]>(() => [{ label: 'Events / s', values: snapshot?.perSecond ?? new Array(60).fill(0), color: '--series-1' }], [snapshot]);
  return (
    <Card
      className="live-card"
      title={
        <span className="live-title">
          <span className={`live-dot${connected ? ' on' : ''}`} aria-hidden="true" /> Live
        </span>
      }
      subtitle="Pushed every second over Server-Sent Events"
    >
      <div className="live-hero">
        <div>
          <div className="hero-figure" data-testid="live-active-users">
            {full(snapshot?.activeUsers5m ?? 0)}
          </div>
          <div className="hero-label">people active in the last 5 minutes</div>
        </div>
        <div className="live-side">
          <div className="live-stat">
            <span className="live-stat-value" data-testid="live-events-minute">
              {full(snapshot?.eventsLastMinute ?? 0)}
            </span>
            <span className="live-stat-label">events in the last minute</span>
          </div>
          <ul className="live-top">
            {(snapshot?.topEvents ?? []).slice(0, 4).map((e) => (
              <li key={e.name}>
                <span>{eventLabel(e.name)}</span>
                <span className="num">{num(e.count)}</span>
              </li>
            ))}
          </ul>
        </div>
      </div>
      <TimeChart timestamps={timestamps} series={series} kind="bars" height={110} seconds ariaLabel="Events per second over the last 60 seconds" />
    </Card>
  );
}

export function Overview() {
  const pid = Number(useParams().pid);
  const { range, setCustom } = useTimeRange();
  const [metric, setMetric] = useState<Metric>('pageviews');
  const [compare, setCompare] = useState(true);
  const overview = useOverview(pid, range);
  const tsOpts = {
    metric: metric === 'visitors' ? ('users' as const) : metric === 'sessions' ? ('sessions' as const) : ('events' as const),
    events: metric === 'pageviews' ? ['$pageview'] : [],
    compare,
    complete: true,
  };
  const ts = useTimeseries(pid, range, tsOpts);
  const annotations = useAnnotations(pid, range);
  const pages = useBreakdown(pid, range, { dimension: 'path', event: '$pageview', limit: 8 });
  const referrers = useBreakdown(pid, range, { dimension: 'referrer', event: '$pageview', limit: 8 });
  const countries = useBreakdown(pid, range, { dimension: 'country', limit: 8 });
  const devices = useBreakdown(pid, range, { dimension: 'device', limit: 6 });
  const browsers = useBreakdown(pid, range, { dimension: 'browser', limit: 6 });

  const c = overview.data?.current;
  const ch = overview.data?.change;
  const label = METRICS.find((m) => m.value === metric)!.label;
  const chartSeries = useMemo<ChartSeries[]>(() => {
    if (!ts.data) return [];
    const s: ChartSeries[] = [{ label, values: ts.data.series[0]?.values ?? [], color: '--series-1', fill: true }];
    if (ts.data.previous?.[0]) s.push({ label: 'Previous period', values: ts.data.previous[0].values, color: '--series-1', comparison: true });
    return s;
  }, [ts.data, label]);

  return (
    <>
      <PageHeader title="Overview" description="Traffic, engagement and acquisition for the selected range.">
        <TimeRangePicker />
      </PageHeader>
      <ErrorNote error={overview.error ?? ts.error} />
      <div className="grid overview-top">
        <LivePanel />
        <div className="stat-grid">
          <StatTile label="Visitors" value={num(c?.visitors)} change={ch?.visitors} hint="vs previous period" />
          <StatTile label="Pageviews" value={num(c?.pageviews)} change={ch?.pageviews} hint="vs previous period" />
          <StatTile label="Sessions" value={num(c?.sessions)} change={ch?.sessions} hint="vs previous period" />
          <StatTile label="Bounce rate" value={pct(c?.bounceRate)} change={ch?.bounceRate} upIsGood={false} hint="single-page sessions" />
          <StatTile label="Avg. session" value={duration(c?.avgSessionSeconds)} change={ch?.avgSessionSeconds} hint="first to last event" />
          <StatTile label="Events" value={num(c?.events)} change={ch?.events} hint="all event types" />
        </div>
      </div>

      <Card
        title="Traffic"
        subtitle={ts.data ? `${ts.data.interval} buckets · from ${ts.data.source === 'raw' ? 'raw events' : `${ts.data.source} continuous aggregate`} · drag across the chart to zoom` : ' '}
        loading={ts.isFetching}
        actions={
          <>
            <Segmented label="Metric" value={metric} options={METRICS} onChange={setMetric} />
            <label className="check-inline">
              <input type="checkbox" checked={compare} onChange={(e) => setCompare(e.target.checked)} /> Compare
            </label>
          </>
        }
        tableView={ts.data ? <SeriesTable timestamps={ts.data.timestamps} series={chartSeries} /> : undefined}
      >
        <ChartLegend series={chartSeries} />
        {ts.data && (
          <TimeChart
            timestamps={ts.data.timestamps}
            series={chartSeries}
            height={280}
            annotations={annotations.data}
            ariaLabel={`${label} over time`}
            onSelectRange={setCustom}
          />
        )}
      </Card>

      <div className="grid cols-2">
        <Card title="Top pages" subtitle="Pageviews by path" loading={pages.isFetching}>
          <BarList items={(pages.data?.rows ?? []).map((r) => ({ key: r.key, label: <span className="mono">{r.key}</span>, value: r.events, secondary: `${full(r.users)} visitors` }))} total={pages.data?.totalEvents} />
        </Card>
        <Card title="Top referrers" subtitle="Pageviews by source" loading={referrers.isFetching}>
          <BarList items={(referrers.data?.rows ?? []).map((r) => ({ key: r.key, label: r.key, value: r.events, secondary: `${full(r.users)} visitors` }))} total={referrers.data?.totalEvents} />
        </Card>
      </div>
      <div className="grid cols-3">
        <Card title="Countries" loading={countries.isFetching}>
          <BarList
            items={(countries.data?.rows ?? []).map((r) => ({
              key: r.key,
              label: (
                <>
                  <span aria-hidden="true">{flag(r.key)}</span> {countryName(r.key)}
                </>
              ),
              value: r.events,
            }))}
            total={countries.data?.totalEvents}
          />
        </Card>
        <Card title="Devices" loading={devices.isFetching}>
          <BarList items={(devices.data?.rows ?? []).map((r) => ({ key: r.key, label: capitalize(r.key), value: r.events }))} total={devices.data?.totalEvents} />
        </Card>
        <Card title="Browsers" loading={browsers.isFetching}>
          <BarList items={(browsers.data?.rows ?? []).map((r) => ({ key: r.key, label: r.key, value: r.events }))} total={browsers.data?.totalEvents} />
        </Card>
      </div>
    </>
  );
}
