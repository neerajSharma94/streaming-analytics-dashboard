import { useMemo } from 'react';
import type { Widget } from '@driftline/shared';
import { useAnnotations, useBreakdown, useFunnel, useOverview, useTimeseries, type Range } from '../api/hooks';
import { useLive } from '../live/LiveProvider';
import { countryName, eventLabel, flag, full, num, pct } from '../lib/format';
import { TimeChart, type ChartSeries } from './TimeChart';
import { BarList, Card } from './ui';

function KpiWidget({ w, pid, range }: { w: Extract<Widget, { type: 'kpi' }>; pid: number; range: Range }) {
  const needsSeries = w.metric === 'events';
  const ts = useTimeseries(pid, range, { metric: 'events', events: w.event ? [w.event] : [] });
  const ov = useOverview(pid, range);
  const bd = useBreakdown(pid, range, { dimension: 'event', limit: 200 });
  let value: number | undefined;
  let change: number | null | undefined;
  if (needsSeries) value = ts.data?.series[0]?.values.reduce((a, b) => a + b, 0);
  else if (w.metric === 'sessions') {
    value = ov.data?.current.sessions;
    change = ov.data?.change.sessions;
  } else if (!w.event) {
    value = ov.data?.current.visitors;
    change = ov.data?.change.visitors;
  } else value = bd.data?.rows.find((r) => r.key === w.event)?.users ?? 0;
  if (needsSeries && w.event === '$pageview') change = ov.data?.change.pageviews;
  if (needsSeries && !w.event) change = ov.data?.change.events;
  const trend = ts.data?.series[0]?.values;
  return (
    <Card className="widget widget-kpi" loading={ts.isFetching || ov.isFetching}>
      <div className="stat-tile bare">
        <div className="stat-label">{w.title}</div>
        <div className="stat-value">{num(value)}</div>
        <div className="stat-foot">
          {change !== undefined && change !== null && (
            <span className={`delta ${Math.abs(change) < 0.5 ? 'delta-flat' : change > 0 ? 'delta-good' : 'delta-bad'}`}>
              {change > 0 ? '↑' : change < 0 ? '↓' : '→'} {Math.abs(change).toFixed(1)}%
            </span>
          )}
          <span className="stat-hint">{w.event ? eventLabel(w.event) : w.metric}</span>
        </div>
        {needsSeries && trend && trend.length > 1 && (
          <svg className="sparkline stat-spark" viewBox={`0 0 ${trend.length} 28`} preserveAspectRatio="none" aria-hidden="true">
            <polyline
              points={trend.map((v, i) => `${i},${28 - 3 - (v / Math.max(1, ...trend)) * 22}`).join(' ')}
              fill="none"
              stroke="var(--text-tertiary)"
              strokeWidth="1.5"
              vectorEffect="non-scaling-stroke"
            />
          </svg>
        )}
      </div>
    </Card>
  );
}

function TimeseriesWidget({ w, pid, range }: { w: Extract<Widget, { type: 'timeseries' }>; pid: number; range: Range }) {
  const ts = useTimeseries(pid, range, { metric: w.metric, events: w.event ? [w.event] : [] });
  const ann = useAnnotations(pid, range);
  const series = useMemo<ChartSeries[]>(() => [{ label: w.title, values: ts.data?.series[0]?.values ?? [], color: '--series-1', fill: true }], [ts.data, w.title]);
  return (
    <Card className="widget" title={w.title} subtitle={`${w.metric === 'users' ? 'Unique users' : 'Events'}${w.event ? ` · ${eventLabel(w.event)}` : ''}`} loading={ts.isFetching}>
      {ts.data && <TimeChart timestamps={ts.data.timestamps} series={series} height={220} annotations={ann.data} ariaLabel={w.title} />}
    </Card>
  );
}

function BreakdownWidget({ w, pid, range }: { w: Extract<Widget, { type: 'breakdown' }>; pid: number; range: Range }) {
  const bd = useBreakdown(pid, range, { dimension: w.dimension, ...(w.event ? { event: w.event } : {}), limit: w.limit });
  return (
    <Card className="widget" title={w.title} subtitle={`By ${w.dimension}${w.event ? ` · ${eventLabel(w.event)}` : ''}`} loading={bd.isFetching}>
      <BarList
        items={(bd.data?.rows ?? []).map((r) => ({
          key: r.key,
          label: w.dimension === 'country' ? `${flag(r.key)} ${countryName(r.key)}` : w.dimension === 'path' ? <span className="mono">{r.key}</span> : r.key,
          value: r.events,
        }))}
        total={bd.data?.totalEvents}
      />
    </Card>
  );
}

function FunnelWidget({ w, pid, range }: { w: Extract<Widget, { type: 'funnel' }>; pid: number; range: Range }) {
  const f = useFunnel(pid, range, w.steps, 60);
  return (
    <Card className="widget" title={w.title} subtitle={f.data ? `${pct(f.data.steps.at(-1)?.conversion)} overall conversion · 1h window` : ' '} loading={f.isFetching}>
      <ol className="funnel-chart compact">
        {(f.data?.steps ?? []).map((s, i) => (
          <li key={i} className="funnel-row">
            <div className="funnel-label">
              <span className="step-num">{i + 1}</span> {eventLabel(s.event)}
            </div>
            <div className="funnel-bar-track" title={`${full(s.users)} users`}>
              <div className="funnel-bar" style={{ width: `${Math.max(0.5, s.conversion * 100)}%` }} />
            </div>
            <div className="funnel-value">
              <strong>{pct(s.conversion)}</strong>
            </div>
          </li>
        ))}
      </ol>
    </Card>
  );
}

function LiveWidget({ w }: { w: Extract<Widget, { type: 'live' }> }) {
  const { snapshot } = useLive();
  const now = snapshot?.at ?? 0;
  const timestamps = useMemo(() => Array.from({ length: 60 }, (_, i) => (Math.floor(now / 1000) - 60 + i) * 1000), [now]);
  const series = useMemo<ChartSeries[]>(() => [{ label: 'Events / s', values: snapshot?.perSecond ?? new Array(60).fill(0), color: '--series-1' }], [snapshot]);
  return (
    <Card className="widget" title={w.title} subtitle={`${full(snapshot?.activeUsers5m ?? 0)} active now · ${full(snapshot?.eventsLastMinute ?? 0)} events last minute`}>
      <TimeChart timestamps={timestamps} series={series} kind="bars" height={200} seconds ariaLabel="Live events per second" />
    </Card>
  );
}

export function WidgetView({ w, pid, range }: { w: Widget; pid: number; range: Range }) {
  switch (w.type) {
    case 'kpi':
      return <KpiWidget w={w} pid={pid} range={range} />;
    case 'timeseries':
      return <TimeseriesWidget w={w} pid={pid} range={range} />;
    case 'breakdown':
      return <BreakdownWidget w={w} pid={pid} range={range} />;
    case 'funnel':
      return <FunnelWidget w={w} pid={pid} range={range} />;
    case 'live':
      return <LiveWidget w={w} />;
  }
}
