import { useState } from 'react';
import { useParams } from 'react-router';
import { useSessions, type SessionSummary } from '../api/hooks';
import { PageHeader } from '../components/Layout';
import { SessionDrawer } from '../components/SessionTimeline';
import { TimeRangePicker } from '../components/TimeRangePicker';
import { Card, ErrorNote } from '../components/ui';
import { VirtualTable, type Column } from '../components/VirtualTable';
import { capitalize, duration, flag, relative } from '../lib/format';
import { useTimeRange } from '../lib/time';

export function Sessions() {
  const pid = Number(useParams().pid);
  const { range } = useTimeRange('1h');
  const [user, setUser] = useState('');
  const q = useSessions(pid, range, user || undefined);
  const [open, setOpen] = useState<string | null>(null);

  const columns: Column<SessionSummary>[] = [
    { key: 'started', header: 'Started', width: '110px', render: (s) => relative(s.startedAt) },
    { key: 'user', header: 'User', width: 'minmax(120px, 1fr)', render: (s) => <span className="mono cell-key">{s.distinctId}</span> },
    {
      key: 'path',
      header: 'Journey',
      width: 'minmax(180px, 2fr)',
      render: (s) => (
        <span className="mono cell-key">
          {s.entryPath ?? '—'} {s.exitPath && s.exitPath !== s.entryPath ? `→ … → ${s.exitPath}` : ''}
        </span>
      ),
    },
    { key: 'events', header: 'Events', width: '80px', align: 'right', render: (s) => s.events },
    { key: 'pages', header: 'Pages', width: '70px', align: 'right', render: (s) => s.pageviews },
    { key: 'dur', header: 'Duration', width: '90px', align: 'right', render: (s) => duration(s.durationSeconds) },
    { key: 'src', header: 'Source', width: 'minmax(110px, 1fr)', render: (s) => <span className="cell-key">{s.referrer ?? '(direct)'}</span> },
    { key: 'geo', header: '', width: '70px', render: (s) => `${flag(s.country)} ${capitalize(s.device)}`.trim() },
  ];

  return (
    <>
      <PageHeader title="Sessions" description="Recent visits. Open one to replay its timeline.">
        <TimeRangePicker defaultPreset="1h" />
      </PageHeader>
      <div className="filter-row">
        <label className="field">
          <span className="field-label">User</span>
          <input className="input" value={user} onChange={(e) => setUser(e.target.value.trim())} placeholder="distinct id" />
        </label>
      </div>
      <ErrorNote error={q.error} />
      <Card title="Latest sessions" subtitle="100 most recent in range" loading={q.isFetching}>
        <VirtualTable label="Sessions" rows={q.data ?? []} columns={columns} rowKey={(s) => s.sessionId} height={620} onRowClick={(s) => setOpen(s.sessionId)} />
      </Card>
      <SessionDrawer projectId={pid} sessionId={open} onClose={() => setOpen(null)} />
    </>
  );
}
