import { useEffect, useState } from 'react';
import { useParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import type { Dashboard, RangePreset } from '@driftline/shared';
import { api, setShareToken } from '../api/client';
import { Logo } from '../components/Layout';
import { TimeRangePicker } from '../components/TimeRangePicker';
import { EmptyState } from '../components/ui';
import { LiveProvider } from '../live/LiveProvider';
import { useTimeRange } from '../lib/time';
import { DashboardGrid } from './Dashboards';

/** Public, read-only view behind a share link: every request carries the token, never a session. */
export function SharedDashboard() {
  const token = useParams().token!;
  const [ready, setReady] = useState(false);
  useEffect(() => {
    setShareToken(token);
    setReady(true);
    return () => setShareToken(null);
  }, [token]);
  const q = useQuery({
    queryKey: ['share', token],
    queryFn: () => api<{ dashboard: Dashboard; project: { id: number; name: string } }>(`/share/${token}`),
    enabled: ready,
    retry: false,
  });
  const { range } = useTimeRange((q.data?.dashboard.range ?? '24h') as RangePreset);
  if (q.error) {
    return (
      <div className="center-page">
        <EmptyState title="This link has expired or was revoked" />
      </div>
    );
  }
  if (!q.data) return null;
  const { dashboard, project } = q.data;
  return (
    <LiveProvider projectId={project.id}>
      <div className="shared-page">
        <header className="shared-header">
          <Logo />
          <div className="shared-title">
            <h1>{dashboard.name}</h1>
            <p className="muted">
              {project.name} · read-only shared view{dashboard.description ? ` · ${dashboard.description}` : ''}
            </p>
          </div>
          <TimeRangePicker defaultPreset={(q.data?.dashboard.range ?? '24h') as RangePreset} />
        </header>
        <DashboardGrid widgets={dashboard.widgets} pid={project.id} range={range} />
      </div>
    </LiveProvider>
  );
}
