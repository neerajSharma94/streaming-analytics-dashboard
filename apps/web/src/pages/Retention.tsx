import { useEffect, useState } from 'react';
import { useParams } from 'react-router';
import { useEventNames, useRetention } from '../api/hooks';
import { PageHeader } from '../components/Layout';
import { TimeRangePicker } from '../components/TimeRangePicker';
import { Card, ErrorNote, EventInput, Segmented } from '../components/ui';
import { dayLabel, full, pct } from '../lib/format';
import { useTimeRange } from '../lib/time';
import { runTask } from '../workers/client';
import type { RetentionView } from '../workers/tasks';

// Sequential blue ramp (one hue, light → dark). Dark mode reverses the walk so
// "near zero" recedes into the dark surface instead of glowing.
const RAMP = ['#cce3fd', '#9dc8f7', '#6aabf1', '#338ced', '#2370cd', '#1757ac', '#0e3d7e'];
const INK_ON = ['#0b0b0b', '#0b0b0b', '#0b0b0b', '#ffffff', '#ffffff', '#ffffff', '#ffffff'];

function cellStyle(v: number, dark: boolean, max: number): { background: string; color: string } {
  const t = max > 0 ? Math.min(1, v / max) : 0;
  let i = Math.min(RAMP.length - 1, Math.floor(t * RAMP.length));
  if (dark) i = RAMP.length - 1 - i;
  return { background: RAMP[i]!, color: INK_ON[i]! };
}

export function Retention() {
  const pid = Number(useParams().pid);
  const { range } = useTimeRange('30d');
  const [period, setPeriod] = useState<'day' | 'week'>('day');
  const [startEvent, setStartEvent] = useState('');
  const [returnEvent, setReturnEvent] = useState('');
  const names = useEventNames(pid, range);
  const ret = useRetention(pid, range, { period, ...(startEvent ? { startEvent } : {}), ...(returnEvent ? { returnEvent } : {}) });
  const [view, setView] = useState<RetentionView | null>(null);
  const dark = typeof document !== 'undefined' && document.documentElement.dataset.theme === 'dark';

  useEffect(() => {
    if (!ret.data) return;
    void runTask('retentionView', ret.data.cohorts).then(setView);
  }, [ret.data]);

  const cohorts = ret.data?.cohorts ?? [];
  const periods = Math.min(view?.maxPeriods ?? 0, period === 'day' ? 31 : 13);
  // Scale colors to the 95th percentile of later-period retention, so neither
  // period 0's 100% nor one outlier cohort washes out the rest of the gradient.
  const later = (view?.rates.flatMap((r) => r.slice(1).filter((v): v is number => v !== null && v > 0)) ?? []).sort((a, b) => a - b);
  const max = Math.max(0.02, later[Math.floor(later.length * 0.95)] ?? 0);
  const totalUsers = cohorts.reduce((s, c) => s + c.size, 0);

  return (
    <>
      <PageHeader title="Retention" description="Of the users who first showed up in a period, how many came back later.">
        <TimeRangePicker defaultPreset="30d" />
      </PageHeader>
      <div className="filter-row">
        <div className="field">
          <span className="field-label">Cohort by</span>
          <Segmented label="Period" value={period} options={[{ value: 'day', label: 'Day' }, { value: 'week', label: 'Week' }] as const} onChange={setPeriod} />
        </div>
        <EventInput label="First did" value={startEvent} onChange={setStartEvent} names={(names.data ?? []).map((n) => n.name)} placeholder="Any activity" />
        <EventInput label="Came back and did" value={returnEvent} onChange={setReturnEvent} names={(names.data ?? []).map((n) => n.name)} placeholder="Any activity" />
      </div>
      <ErrorNote error={ret.error} />
      <Card
        title="Cohorts"
        subtitle={`${full(totalUsers)} users in ${cohorts.length} cohorts · color scaled to ${pct(max, 0)} · matrix computed in a Web Worker`}
        loading={ret.isFetching}
        actions={
          <div className="ramp-legend" aria-label="Color scale">
            <span>0%</span>
            {RAMP.map((c, i) => (
              <span key={c} className="ramp-swatch" style={{ background: dark ? RAMP[RAMP.length - 1 - i] : c }} />
            ))}
            <span>{pct(max, 0)}+</span>
          </div>
        }
      >
        {view && cohorts.length > 0 ? (
          <div className="cohort-scroll">
            <table className="cohort-table">
              <thead>
                <tr>
                  <th>Cohort</th>
                  <th className="num">Users</th>
                  {Array.from({ length: periods }, (_, i) => (
                    <th key={i} className="num">
                      {period === 'day' ? `D${i}` : `W${i}`}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                <tr className="cohort-avg">
                  <th scope="row">All cohorts</th>
                  <td className="num">{full(totalUsers)}</td>
                  {view.average.slice(0, periods).map((v, i) => (
                    <td key={i} className="num">
                      {v === null ? '' : pct(v, i === 0 ? 0 : 1)}
                    </td>
                  ))}
                </tr>
                {cohorts.map((c, ci) => (
                  <tr key={c.start}>
                    <th scope="row">{dayLabel(c.start)}</th>
                    <td className="num">{full(c.size)}</td>
                    {Array.from({ length: periods }, (_, i) => {
                      const v = view.rates[ci]?.[i];
                      if (v === null || v === undefined) return <td key={i} className="cohort-empty" />;
                      const style = i === 0 || v === 0 ? { background: 'var(--surface-2)', color: 'var(--text-secondary)' } : cellStyle(v, dark, max);
                      return (
                        <td key={i} className="cohort-cell" style={style} title={`${dayLabel(c.start)} cohort, ${period} ${i}: ${pct(v)} (${full(c.retained[i] ?? 0)} of ${full(c.size)})`}>
                          {pct(v, 0)}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          !ret.isFetching && <div className="empty-inline">No cohorts in this range.</div>
        )}
      </Card>
    </>
  );
}
