import { useEffect, useState } from 'react';
import { useParams } from 'react-router';
import { useEventNames, useFunnel } from '../api/hooks';
import { PageHeader } from '../components/Layout';
import { TimeRangePicker } from '../components/TimeRangePicker';
import { Card, EmptyState, ErrorNote, EventInput } from '../components/ui';
import { duration, eventLabel, full, pct } from '../lib/format';
import { useTimeRange } from '../lib/time';

const WINDOWS = [
  { value: 30, label: '30 minutes' },
  { value: 60, label: '1 hour' },
  { value: 1440, label: '1 day' },
  { value: 10080, label: '7 days' },
];

const PRESETS: Record<string, string[]> = {
  purchase: ['view_product', 'add_to_cart', 'checkout_started', 'purchase'],
  docs: ['$pageview', 'copy_code', 'signup'],
};

export function Funnels() {
  const pid = Number(useParams().pid);
  const { range } = useTimeRange('7d');
  const names = useEventNames(pid, range);
  const [steps, setSteps] = useState<string[]>([]);
  const [windowMinutes, setWindowMinutes] = useState(60);
  const [draft, setDraft] = useState<string[]>([]);

  // Pick a sensible starting funnel from what this project actually tracks.
  useEffect(() => {
    if (steps.length || !names.data) return;
    const known = new Set(names.data.map((n) => n.name));
    const preset = Object.values(PRESETS).find((p) => p.every((s) => known.has(s))) ?? names.data.slice(0, 3).map((n) => n.name);
    setSteps(preset);
    setDraft(preset);
  }, [names.data, steps.length]);

  const funnel = useFunnel(pid, range, steps, windowMinutes);
  const eventNames = (names.data ?? []).map((n) => n.name);
  const update = (i: number, v: string) => setDraft((d) => d.map((s, j) => (j === i ? v : s)));
  const move = (i: number, by: number) =>
    setDraft((d) => {
      const n = [...d];
      const j = i + by;
      if (j < 0 || j >= n.length) return d;
      [n[i], n[j]] = [n[j]!, n[i]!];
      return n;
    });
  const valid = draft.length >= 2 && draft.every((s) => s.trim());
  const dirty = JSON.stringify(draft) !== JSON.stringify(steps);
  const first = funnel.data?.steps[0]?.users ?? 0;

  return (
    <>
      <PageHeader title="Funnels" description="Ordered conversion: each step must follow the previous one within the window.">
        <TimeRangePicker defaultPreset="7d" />
      </PageHeader>
      <div className="grid funnel-layout">
        <Card title="Steps">
          <form
            className="funnel-builder"
            onSubmit={(e) => {
              e.preventDefault();
              if (valid) setSteps(draft.map((s) => s.trim()));
            }}
          >
            <ol className="step-list">
              {draft.map((s, i) => (
                <li key={i} className="step-item">
                  <span className="step-num">{i + 1}</span>
                  <EventInput label={`Step ${i + 1}`} value={s} onChange={(v) => update(i, v)} names={eventNames} placeholder="Event name" allowEmpty={false} />
                  <div className="step-actions">
                    <button type="button" className="btn btn-ghost btn-icon btn-xs" aria-label={`Move step ${i + 1} up`} onClick={() => move(i, -1)} disabled={i === 0}>
                      ↑
                    </button>
                    <button type="button" className="btn btn-ghost btn-icon btn-xs" aria-label={`Move step ${i + 1} down`} onClick={() => move(i, 1)} disabled={i === draft.length - 1}>
                      ↓
                    </button>
                    <button type="button" className="btn btn-ghost btn-icon btn-xs" aria-label={`Remove step ${i + 1}`} onClick={() => setDraft((d) => d.filter((_, j) => j !== i))} disabled={draft.length <= 2}>
                      ✕
                    </button>
                  </div>
                </li>
              ))}
            </ol>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setDraft((d) => [...d, ''])} disabled={draft.length >= 8}>
              + Add step
            </button>
            <label className="field">
              <span className="field-label">Conversion window</span>
              <select className="input" value={windowMinutes} onChange={(e) => setWindowMinutes(Number(e.target.value))}>
                {WINDOWS.map((w) => (
                  <option key={w.value} value={w.value}>
                    {w.label}
                  </option>
                ))}
              </select>
            </label>
            <button type="submit" className="btn btn-primary" disabled={!valid || !dirty}>
              Run funnel
            </button>
          </form>
        </Card>
        <Card
          title="Conversion"
          subtitle={funnel.data ? `${full(first)} users entered · ${pct(funnel.data.steps.at(-1)?.conversion)} converted overall` : ' '}
          loading={funnel.isFetching}
          tableView={
            funnel.data ? (
              <table className="table">
                <thead>
                  <tr>
                    <th>Step</th>
                    <th className="num">Users</th>
                    <th className="num">Overall</th>
                    <th className="num">From previous</th>
                    <th className="num">Median time</th>
                  </tr>
                </thead>
                <tbody>
                  {funnel.data.steps.map((s, i) => (
                    <tr key={i}>
                      <td>{eventLabel(s.event)}</td>
                      <td className="num">{full(s.users)}</td>
                      <td className="num">{pct(s.conversion)}</td>
                      <td className="num">{i === 0 ? '—' : pct(s.stepConversion)}</td>
                      <td className="num">{duration(s.medianSecondsFromPrevious)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : undefined
          }
        >
          <ErrorNote error={funnel.error} />
          {funnel.data && first === 0 && <EmptyState title="Nobody entered this funnel">Try a longer range or a different first step.</EmptyState>}
          {funnel.data && first > 0 && (
            <ol className="funnel-chart" aria-label="Funnel conversion by step">
              {funnel.data.steps.map((s, i) => {
                const prev = funnel.data.steps[i - 1];
                return (
                  <li key={i} className="funnel-step">
                    {i > 0 && (
                      <div className="funnel-drop">
                        <span>
                          ↓ {pct(s.stepConversion)} continued · {full((prev?.users ?? 0) - s.users)} dropped
                        </span>
                        {s.medianSecondsFromPrevious !== null && <span className="muted">median {duration(s.medianSecondsFromPrevious)}</span>}
                      </div>
                    )}
                    <div className="funnel-row">
                      <div className="funnel-label">
                        <span className="step-num">{i + 1}</span> {eventLabel(s.event)}
                      </div>
                      <div className="funnel-bar-track" title={`${eventLabel(s.event)}: ${full(s.users)} users (${pct(s.conversion)})`}>
                        <div className="funnel-bar" style={{ width: `${Math.max(0.5, s.conversion * 100)}%` }} />
                      </div>
                      <div className="funnel-value">
                        <strong>{pct(s.conversion)}</strong>
                        <span className="muted">{full(s.users)}</span>
                      </div>
                    </div>
                  </li>
                );
              })}
            </ol>
          )}
        </Card>
      </div>
    </>
  );
}
