import { useEffect, useMemo, useState } from 'react';
import { useParams, useSearchParams } from 'react-router';
import type { BreakdownRow } from '@driftline/shared';
import { useBreakdown, useEventNames, useTimeseries } from '../api/hooks';
import { PageHeader } from '../components/Layout';
import { TimeChart } from '../components/TimeChart';
import { TimeRangePicker } from '../components/TimeRangePicker';
import { Card, ErrorNote, EventInput, Segmented } from '../components/ui';
import { VirtualTable, type Column } from '../components/VirtualTable';
import { downloadText } from '../lib/download';
import { countryName, flag, full, num, pct } from '../lib/format';
import { useTimeRange } from '../lib/time';
import { runTask } from '../workers/client';
import type { SortFilterOutput } from '../workers/tasks';

const DIMENSIONS = [
  { value: 'path', label: 'Page' },
  { value: 'referrer', label: 'Referrer' },
  { value: 'country', label: 'Country' },
  { value: 'device', label: 'Device' },
  { value: 'browser', label: 'Browser' },
  { value: 'os', label: 'OS' },
  { value: 'event', label: 'Event' },
] as const;
type Dim = (typeof DIMENSIONS)[number]['value'];

const LIMITS = [
  { value: '100', label: '100' },
  { value: '1000', label: '1k' },
  { value: '10000', label: '10k' },
] as const;

type SortKey = 'key' | 'events' | 'users' | 'share';
type Row = BreakdownRow & { share: number };

export function Breakdowns() {
  const pid = Number(useParams().pid);
  const { range } = useTimeRange();
  const [params, setParams] = useSearchParams();
  const dimension = (params.get('dim') as Dim | null) ?? 'path';
  const [event, setEvent] = useState(params.get('event') ?? '');
  const [limit, setLimit] = useState<'100' | '1000' | '10000'>('1000');
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<{ key: SortKey; dir: 'asc' | 'desc' }>({ key: 'events', dir: 'desc' });
  const [view, setView] = useState<SortFilterOutput | null>(null);
  const [workerMs, setWorkerMs] = useState<number | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const names = useEventNames(pid, range);
  const bd = useBreakdown(pid, range, { dimension, ...(event && dimension !== 'event' ? { event } : {}), limit: Number(limit) });

  // Search + sort happen in a Web Worker: a 10k-row re-sort never blocks typing.
  useEffect(() => {
    if (!bd.data) return;
    let cancelled = false;
    const t0 = performance.now();
    void runTask('sortFilter', { rows: bd.data.rows, query, sortKey: sort.key, dir: sort.dir, totalEvents: bd.data.totalEvents }).then((r) => {
      if (cancelled) return;
      setView(r);
      setWorkerMs(performance.now() - t0);
    });
    return () => {
      cancelled = true;
    };
  }, [bd.data, query, sort]);

  useEffect(() => setSelected(null), [dimension, event]);

  const filter = selected !== null && dimension !== 'event' ? `${dimension}:${selected}` : undefined;
  const ts = useTimeseries(pid, range, { metric: 'events', complete: true, ...(dimension === 'event' && selected ? { events: [selected] } : {}), ...(filter ? { filter } : {}) });

  const dimLabel = DIMENSIONS.find((d) => d.value === dimension)!.label;
  const columns = useMemo<Column<Row>[]>(
    () => [
      {
        key: 'key',
        header: dimLabel,
        width: 'minmax(0, 1fr)',
        sortable: true,
        render: (r) => (
          <span className={`cell-key ${dimension === 'path' ? 'mono' : ''}`} title={r.key}>
            {dimension === 'country' ? `${flag(r.key)} ${countryName(r.key)}` : r.key}
          </span>
        ),
      },
      { key: 'events', header: 'Events', width: '110px', align: 'right', sortable: true, render: (r) => full(r.events) },
      { key: 'users', header: 'Users', width: '110px', align: 'right', sortable: true, render: (r) => full(r.users) },
      {
        key: 'share',
        header: 'Share',
        width: '160px',
        align: 'right',
        sortable: true,
        render: (r) => (
          <span className="share-cell">
            <span className="share-bar" style={{ width: `${Math.max(2, r.share * 100)}%` }} />
            <span>{pct(r.share)}</span>
          </span>
        ),
      },
    ],
    [dimLabel, dimension],
  );

  const exportCsv = async () => {
    if (!view) return;
    const csv = await runTask('toCsv', {
      columns: [dimLabel.toLowerCase(), 'events', 'users', 'share'],
      rows: view.rows.map((r) => [r.key, r.events, r.users, r.share.toFixed(6)]),
    });
    downloadText(`breakdown-${dimension}-${new Date(range.from).toISOString().slice(0, 10)}.csv`, csv);
  };

  return (
    <>
      <PageHeader title="Breakdowns" description="Slice any event by a dimension. Click a row to chart it.">
        <TimeRangePicker />
      </PageHeader>
      <div className="filter-row">
        <Segmented
          label="Dimension"
          value={dimension}
          options={DIMENSIONS}
          onChange={(d) =>
            setParams(
              (p) => {
                p.set('dim', d);
                return p;
              },
              { replace: true },
            )
          }
        />
        {dimension !== 'event' && <EventInput label="Event" value={event} onChange={setEvent} names={(names.data ?? []).map((n) => n.name)} />}
        <label className="field">
          <span className="field-label">Search</span>
          <input className="input" type="search" placeholder={`Filter ${dimLabel.toLowerCase()}s…`} value={query} onChange={(e) => setQuery(e.target.value)} />
        </label>
        <div className="field">
          <span className="field-label">Rows</span>
          <Segmented label="Row limit" value={limit} options={LIMITS} onChange={setLimit} />
        </div>
      </div>
      <ErrorNote error={bd.error} />
      {selected !== null && ts.data && (
        <Card
          title={
            <>
              Events where {dimLabel.toLowerCase()} = <span className="mono">{selected}</span>
            </>
          }
          actions={
            <button type="button" className="btn btn-ghost btn-xs" onClick={() => setSelected(null)}>
              Clear
            </button>
          }
          loading={ts.isFetching}
        >
          <TimeChart timestamps={ts.data.timestamps} series={[{ label: selected, values: ts.data.series[0]?.values ?? [], color: '--series-1', fill: true }]} height={180} ariaLabel={`Events for ${selected}`} />
        </Card>
      )}
      <Card
        title={`${dimLabel}s`}
        subtitle={
          bd.data && view
            ? `${full(view.rows.length)} of ${full(bd.data.rows.length)}${bd.data.truncated ? '+' : ''} rows · ${num(bd.data.totalEvents)} events total · sorted off the main thread in ${workerMs?.toFixed(0) ?? '–'} ms`
            : 'Loading…'
        }
        loading={bd.isFetching}
        actions={
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => void exportCsv()} disabled={!view}>
            Export CSV
          </button>
        }
      >
        <VirtualTable
          label={`${dimLabel} breakdown`}
          rows={view?.rows ?? []}
          columns={columns}
          rowKey={(r) => r.key}
          sort={sort}
          onSort={(k) => setSort((s) => ({ key: k as SortKey, dir: s.key === k && s.dir === 'desc' ? 'asc' : 'desc' }))}
          onRowClick={(r) => setSelected(r.key)}
          height={Math.min(560, Math.max(120, (view?.rows.length ?? 0) * 40))}
        />
      </Card>
    </>
  );
}
