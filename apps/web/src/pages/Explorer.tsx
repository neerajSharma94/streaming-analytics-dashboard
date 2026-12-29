import { useEffect, useMemo, useState } from 'react';
import { useParams } from 'react-router';
import { useInfiniteQuery } from '@tanstack/react-query';
import type { EventRow, LiveTailEvent } from '@driftline/shared';
import { fetchEvents, useEventNames } from '../api/hooks';
import { qs } from '../api/client';
import { PageHeader } from '../components/Layout';
import { SessionDrawer } from '../components/SessionTimeline';
import { TimeRangePicker } from '../components/TimeRangePicker';
import { Card, ErrorNote, EventInput } from '../components/ui';
import { VirtualTable, type Column } from '../components/VirtualTable';
import { useLive } from '../live/LiveProvider';
import { capitalize, dayLabel, eventLabel, flag, full, timeOnly } from '../lib/format';
import { useTimeRange } from '../lib/time';

type Row = (EventRow | LiveTailEvent) & { live?: boolean };
const TAIL_CAP = 2000;

export function Explorer() {
  const pid = Number(useParams().pid);
  const { range } = useTimeRange('1h');
  const names = useEventNames(pid, range);
  const [event, setEvent] = useState('');
  const [distinctId, setDistinctId] = useState('');
  const [path, setPath] = useState('');
  const [tailOn, setTailOn] = useState(true);
  const [tail, setTail] = useState<Row[]>([]);
  const [session, setSession] = useState<string | null>(null);
  const { subscribeTail } = useLive();

  const params = useMemo(
    () => ({ from: range.from, to: range.to, event: event || undefined, distinctId: distinctId || undefined, filter: path ? `path:${path}` : undefined }),
    [range.from, range.to, event, distinctId, path],
  );
  // Freeze the paging window to when the filters were set; live rows arrive via the tail instead.
  const frozen = useMemo(() => params, [event, distinctId, path, range.preset]); // eslint-disable-line react-hooks/exhaustive-deps

  const q = useInfiniteQuery({
    queryKey: ['events', pid, frozen],
    queryFn: ({ pageParam }) => fetchEvents(pid, { ...frozen, limit: 200, cursor: pageParam }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });

  useEffect(() => setTail([]), [frozen]);

  useEffect(() => {
    if (!tailOn) return;
    return subscribeTail((events) => {
      const matching = events.filter(
        (e) => (!event || e.name === event) && (!distinctId || e.distinctId === distinctId) && (!path || e.path === path),
      );
      if (matching.length === 0) return;
      setTail((t) => [...matching.reverse().map((e) => ({ ...e, live: true })), ...t].slice(0, TAIL_CAP));
    });
  }, [tailOn, subscribeTail, event, distinctId, path]);

  const rows = useMemo<Row[]>(() => {
    const seen = new Set<string>();
    const out: Row[] = [];
    for (const r of [...tail, ...(q.data?.pages.flatMap((p) => p.events) ?? [])]) {
      if (seen.has(r.messageId)) continue;
      seen.add(r.messageId);
      out.push(r);
    }
    return out;
  }, [tail, q.data]);

  const columns: Column<Row>[] = [
    {
      key: 'ts',
      header: 'Time',
      width: '150px',
      render: (r) => (
        <span className="mono">
          {r.live && <span className="new-dot" title="Arrived live" />}
          {dayLabel(r.ts)} {timeOnly(r.ts, true)}
        </span>
      ),
    },
    { key: 'event', header: 'Event', width: 'minmax(120px, 1fr)', render: (r) => <span className="event-name">{eventLabel(r.name)}</span> },
    { key: 'path', header: 'Path', width: 'minmax(140px, 1.4fr)', render: (r) => <span className="mono cell-key">{r.path ?? '—'}</span> },
    { key: 'user', header: 'User', width: 'minmax(120px, 1fr)', render: (r) => <span className="mono cell-key">{r.distinctId}</span> },
    { key: 'country', header: 'Country', width: '80px', render: (r) => <span title={r.country ?? ''}>{flag(r.country)} {r.country ?? ''}</span> },
    { key: 'device', header: 'Device', width: '150px', render: (r) => <span className="muted">{capitalize(r.device)} · {r.browser}</span> },
  ];

  const csvHref = `/api/projects/${pid}/events.csv${qs({ ...params })}`;

  return (
    <>
      <PageHeader title="Events" description="Every raw event, newest first. Click a row to open its session timeline.">
        <TimeRangePicker defaultPreset="1h" />
      </PageHeader>
      <div className="filter-row">
        <EventInput label="Event" value={event} onChange={setEvent} names={(names.data ?? []).map((n) => n.name)} />
        <label className="field">
          <span className="field-label">User</span>
          <input className="input" value={distinctId} onChange={(e) => setDistinctId(e.target.value.trim())} placeholder="distinct id" />
        </label>
        <label className="field">
          <span className="field-label">Path</span>
          <input className="input" value={path} onChange={(e) => setPath(e.target.value.trim())} placeholder="/pricing" />
        </label>
        <label className="switch">
          <input type="checkbox" checked={tailOn} onChange={(e) => setTailOn(e.target.checked)} data-testid="live-tail-toggle" />
          <span className="switch-track" aria-hidden="true" />
          Live tail
        </label>
      </div>
      <ErrorNote error={q.error} />
      <Card
        title="Event stream"
        subtitle={`${full(rows.length)} loaded${tail.length ? ` · ${full(tail.length)} arrived live` : ''}${q.hasNextPage ? ' · scroll for more' : ''}`}
        actions={
          <a className="btn btn-secondary btn-sm" href={csvHref} download>
            Export CSV
          </a>
        }
      >
        <VirtualTable
          label="Events"
          rows={rows}
          columns={columns}
          rowKey={(r) => r.messageId}
          height={600}
          rowHeight={38}
          onRowClick={(r) => r.sessionId && setSession(r.sessionId)}
          onEndReached={() => {
            if (q.hasNextPage && !q.isFetchingNextPage) void q.fetchNextPage();
          }}
          footer={q.isFetchingNextPage ? 'Loading more…' : !q.hasNextPage && rows.length > 0 ? 'End of range' : null}
        />
      </Card>
      <SessionDrawer projectId={pid} sessionId={session} onClose={() => setSession(null)} />
    </>
  );
}
