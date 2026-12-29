import { useEffect, useMemo, useState } from 'react';
import { useParams } from 'react-router';
import { alertRuleInputSchema, COMPARATOR_LABEL, type AlertRule, type AlertRuleInput } from '@driftline/shared';
import { useAlertEvents, useDeleteRule, useDeliveries, useEventNames, useMe, useRulePreview, useRules, useSaveRule } from '../api/hooks';
import { PageHeader } from '../components/Layout';
import { TimeChart } from '../components/TimeChart';
import { Card, EmptyState, ErrorNote, EventInput, Modal, Segmented, StatusBadge } from '../components/ui';
import { eventLabel, num, relative } from '../lib/format';

type Draft = {
  name: string;
  metricType: 'event_count' | 'unique_users';
  event: string;
  windowMinutes: number;
  kind: 'threshold' | 'anomaly';
  comparator: 'gt' | 'gte' | 'lt' | 'lte';
  value: number;
  zThreshold: number;
  baselineWindows: number;
  direction: 'up' | 'down' | 'both';
  minCount: number;
  cooldownMinutes: number;
  webhookUrl: string;
  enabled: boolean;
};

const EMPTY: Draft = {
  name: '',
  metricType: 'event_count',
  event: '',
  windowMinutes: 5,
  kind: 'threshold',
  comparator: 'gt',
  value: 100,
  zThreshold: 3,
  baselineWindows: 24,
  direction: 'both',
  minCount: 10,
  cooldownMinutes: 10,
  webhookUrl: '',
  enabled: true,
};

function fromRule(r: AlertRule): Draft {
  return {
    ...EMPTY,
    name: r.name,
    metricType: r.metric.type,
    event: r.metric.event ?? '',
    windowMinutes: r.windowMinutes,
    kind: r.condition.kind,
    ...(r.condition.kind === 'threshold'
      ? { comparator: r.condition.comparator, value: r.condition.value }
      : { zThreshold: r.condition.zThreshold, baselineWindows: r.condition.baselineWindows, direction: r.condition.direction, minCount: r.condition.minCount }),
    cooldownMinutes: r.cooldownMinutes,
    webhookUrl: r.webhookUrl ?? '',
    enabled: r.enabled,
  };
}

function toInput(d: Draft): AlertRuleInput {
  return {
    name: d.name.trim() || 'Untitled alert',
    enabled: d.enabled,
    metric: { type: d.metricType, event: d.event.trim() || null },
    windowMinutes: d.windowMinutes,
    condition:
      d.kind === 'threshold'
        ? { kind: 'threshold', comparator: d.comparator, value: d.value }
        : { kind: 'anomaly', zThreshold: d.zThreshold, baselineWindows: d.baselineWindows, direction: d.direction, minCount: d.minCount },
    cooldownMinutes: d.cooldownMinutes,
    webhookUrl: d.webhookUrl.trim() || null,
  };
}

export function describeCondition(r: Pick<AlertRule, 'metric' | 'windowMinutes' | 'condition'>): string {
  const what = `${r.metric.type === 'unique_users' ? 'Unique users' : 'Events'}${r.metric.event ? ` of ${eventLabel(r.metric.event)}` : ''} per ${r.windowMinutes}m`;
  if (r.condition.kind === 'threshold') return `${what} ${COMPARATOR_LABEL[r.condition.comparator]} ${num(r.condition.value)}`;
  const dir = r.condition.direction === 'both' ? '±' : r.condition.direction === 'up' ? '+' : '−';
  return `${what}: |z| ${dir} ≥ ${r.condition.zThreshold} vs last ${r.condition.baselineWindows} windows`;
}

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setV(value), ms);
    return () => clearTimeout(id);
  }, [value, ms]);
  return v;
}

function RuleEditor({ pid, rule, onClose }: { pid: number; rule: AlertRule | null; onClose: () => void }) {
  const [d, setD] = useState<Draft>(rule ? fromRule(rule) : EMPTY);
  const save = useSaveRule(pid);
  const names = useEventNames(pid, { from: Date.now() - 7 * 86_400_000, to: Date.now() });
  const input = useMemo(() => toInput(d), [d]);
  const parsed = alertRuleInputSchema.safeParse(input);
  const debounced = useDebounced(parsed.success ? input : null, 400);
  const preview = useRulePreview(pid, debounced);
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD((x) => ({ ...x, [k]: v }));

  const p = preview.data;
  const ev = p?.evaluation;
  const timestamps = p ? p.windows.map((_, i) => p.end - (p.windows.length - i) * p.windowMinutes * 60_000) : [];
  const reference =
    d.kind === 'threshold'
      ? { value: d.value, label: 'Threshold' }
      : ev?.baselineMean !== null && ev?.baselineMean !== undefined && ev.baselineStd !== null
        ? { value: Math.max(0, ev.baselineMean + (d.direction === 'down' ? -1 : 1) * d.zThreshold * ev.baselineStd), label: `Baseline ${d.direction === 'down' ? '−' : '+'}${d.zThreshold}σ` }
        : null;

  return (
    <Modal open onClose={onClose} title={rule ? `Edit “${rule.name}”` : 'New alert'} wide>
      <form
        className="rule-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (!parsed.success) return;
          save.mutate({ ...(rule ? { id: rule.id } : {}), rule: input }, { onSuccess: onClose });
        }}
      >
        <div className="rule-fields">
          <label className="field">
            <span className="field-label">Name</span>
            <input className="input" value={d.name} onChange={(e) => set('name', e.target.value)} placeholder="Checkout errors spike" required />
          </label>
          <div className="field-row">
            <label className="field">
              <span className="field-label">Measure</span>
              <select className="input" value={d.metricType} onChange={(e) => set('metricType', e.target.value as Draft['metricType'])}>
                <option value="event_count">Event count</option>
                <option value="unique_users">Unique users</option>
              </select>
            </label>
            <EventInput label="Of event" value={d.event} onChange={(v) => set('event', v)} names={(names.data ?? []).map((n) => n.name)} placeholder="Any event" />
            <label className="field field-narrow">
              <span className="field-label">Window (min)</span>
              <input className="input" type="number" min={1} max={1440} value={d.windowMinutes} onChange={(e) => set('windowMinutes', Number(e.target.value))} />
            </label>
          </div>
          <div className="field">
            <span className="field-label">Condition</span>
            <Segmented
              label="Condition type"
              value={d.kind}
              options={[
                { value: 'threshold', label: 'Threshold' },
                { value: 'anomaly', label: 'Anomaly (z-score)' },
              ] as const}
              onChange={(v) => set('kind', v)}
            />
          </div>
          {d.kind === 'threshold' ? (
            <div className="field-row">
              <label className="field field-narrow">
                <span className="field-label">Is</span>
                <select className="input" value={d.comparator} onChange={(e) => set('comparator', e.target.value as Draft['comparator'])}>
                  <option value="gt">above</option>
                  <option value="gte">at or above</option>
                  <option value="lt">below</option>
                  <option value="lte">at or below</option>
                </select>
              </label>
              <label className="field field-narrow">
                <span className="field-label">Value</span>
                <input className="input" type="number" min={0} value={d.value} onChange={(e) => set('value', Number(e.target.value))} />
              </label>
            </div>
          ) : (
            <div className="field-row">
              <label className="field field-narrow">
                <span className="field-label">|z| ≥</span>
                <input className="input" type="number" min={1} max={10} step={0.5} value={d.zThreshold} onChange={(e) => set('zThreshold', Number(e.target.value))} />
              </label>
              <label className="field field-narrow">
                <span className="field-label">Baseline windows</span>
                <input className="input" type="number" min={4} max={168} value={d.baselineWindows} onChange={(e) => set('baselineWindows', Number(e.target.value))} />
              </label>
              <label className="field field-narrow">
                <span className="field-label">Direction</span>
                <select className="input" value={d.direction} onChange={(e) => set('direction', e.target.value as Draft['direction'])}>
                  <option value="both">spike or drop</option>
                  <option value="up">spike</option>
                  <option value="down">drop</option>
                </select>
              </label>
              <label className="field field-narrow">
                <span className="field-label">Noise floor</span>
                <input className="input" type="number" min={0} value={d.minCount} onChange={(e) => set('minCount', Number(e.target.value))} />
              </label>
            </div>
          )}
          <div className="field-row">
            <label className="field field-narrow">
              <span className="field-label">Cooldown (min)</span>
              <input className="input" type="number" min={0} max={1440} value={d.cooldownMinutes} onChange={(e) => set('cooldownMinutes', Number(e.target.value))} />
            </label>
            <label className="field">
              <span className="field-label">Webhook URL (optional)</span>
              <input className="input" type="url" value={d.webhookUrl} onChange={(e) => set('webhookUrl', e.target.value)} placeholder="https://hooks.example.com/driftline" />
            </label>
          </div>
          {!parsed.success && <div className="field-error">{parsed.error.issues[0]?.path.join('.')}: {parsed.error.issues[0]?.message}</div>}
        </div>
        <div className="rule-preview">
          <div className="rule-preview-head">
            <strong>Preview against live data</strong>
            {ev && (ev.breached ? <StatusBadge status="critical" label="Would fire now" /> : <StatusBadge status="good" label="Within limits" />)}
          </div>
          {p && (
            <TimeChart
              timestamps={timestamps}
              series={[{ label: d.metricType === 'unique_users' ? 'Unique users' : 'Events', values: p.windows, color: '--series-1' }]}
              kind="bars"
              height={170}
              threshold={reference}
              ariaLabel="Rule windows"
            />
          )}
          <p className="rule-preview-msg">{ev ? ev.message : preview.error ? (preview.error as Error).message : 'Fill in the rule to preview it.'}</p>
          {ev?.skipped && <p className="muted small">Not evaluated: {ev.skipped}</p>}
        </div>
        <ErrorNote error={save.error} />
        <footer className="modal-footer">
          <label className="check-inline">
            <input type="checkbox" checked={d.enabled} onChange={(e) => set('enabled', e.target.checked)} /> Enabled
          </label>
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={!parsed.success || save.isPending}>
            {rule ? 'Save changes' : 'Create alert'}
          </button>
        </footer>
      </form>
    </Modal>
  );
}

export function Alerts() {
  const pid = Number(useParams().pid);
  const rules = useRules(pid);
  const events = useAlertEvents(pid);
  const del = useDeleteRule(pid);
  const save = useSaveRule(pid);
  const { data: me } = useMe();
  const owner = me?.projects.find((p) => p.id === pid)?.role === 'owner';
  const deliveries = useDeliveries(pid, owner);
  const [editing, setEditing] = useState<AlertRule | null | 'new'>(null);
  const firing = (rules.data ?? []).filter((r) => r.enabled && r.state === 'firing').length;

  return (
    <>
      <PageHeader
        title="Alerts"
        description={
          import.meta.env.VITE_DEMO === '1'
            ? 'Threshold and z-score anomaly rules, evaluated every 10 seconds (in your browser) on the minute rollups.'
            : 'Threshold and z-score anomaly rules, evaluated every 30 seconds on the minute rollups.'
        }
      >
        {owner && (
          <button type="button" className="btn btn-primary" onClick={() => setEditing('new')}>
            New alert
          </button>
        )}
      </PageHeader>
      <ErrorNote error={rules.error} />
      <Card title="Rules" subtitle={rules.data ? `${rules.data.length} rules · ${firing} firing` : ' '}>
        {rules.data && rules.data.length === 0 ? (
          <EmptyState title="No alert rules yet">Create one to get notified in-app and by webhook.</EmptyState>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Status</th>
                  <th>Rule</th>
                  <th className="num">Last value</th>
                  <th>Evaluated</th>
                  <th>Last fired</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {(rules.data ?? []).map((r) => (
                  <tr key={r.id} data-testid={`rule-${r.id}`}>
                    <td>
                      {!r.enabled ? <StatusBadge status="neutral" label="Paused" /> : r.state === 'firing' ? <StatusBadge status="critical" label="Firing" /> : <StatusBadge status="good" label="OK" />}
                    </td>
                    <td>
                      <div className="rule-name">{r.name}</div>
                      <div className="muted small">
                        {describeCondition(r)}
                        {r.webhookUrl ? ' · webhook' : ''}
                      </div>
                    </td>
                    <td className="num">{r.lastValue === null ? '—' : num(r.lastValue)}</td>
                    <td className="muted">{r.lastEvaluatedAt ? relative(r.lastEvaluatedAt) : 'never'}</td>
                    <td className="muted">{r.lastTriggeredAt ? relative(r.lastTriggeredAt) : '—'}</td>
                    <td className="row-actions">
                      {owner && (
                        <>
                          <button
                            type="button"
                            className="btn btn-ghost btn-xs"
                            onClick={() => save.mutate({ id: r.id, rule: { ...toInput(fromRule(r)), enabled: !r.enabled } })}
                          >
                            {r.enabled ? 'Pause' : 'Resume'}
                          </button>
                          <button type="button" className="btn btn-ghost btn-xs" onClick={() => setEditing(r)}>
                            Edit
                          </button>
                          <button
                            type="button"
                            className="btn btn-ghost btn-xs danger"
                            onClick={() => {
                              if (confirm(`Delete “${r.name}”?`)) del.mutate(r.id);
                            }}
                          >
                            Delete
                          </button>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      <div className="grid cols-2">
        <Card title="History" subtitle="State changes, newest first">
          {(events.data ?? []).length === 0 ? (
            <div className="empty-inline">Nothing has fired yet.</div>
          ) : (
            <ul className="history-list" data-testid="alert-history">
              {events.data!.map((e) => (
                <li key={e.id}>
                  {e.state === 'firing' ? <StatusBadge status="critical" label="Fired" /> : <StatusBadge status="good" label="Resolved" />}
                  <div>
                    <div className="history-msg">{e.message}</div>
                    <div className="muted small">{relative(e.createdAt)}</div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card title="Webhook deliveries" subtitle="Signed with HMAC-SHA256, retried with exponential backoff">
          {(deliveries.data ?? []).length === 0 ? (
            <div className="empty-inline">No webhook deliveries.</div>
          ) : (
            <table className="table compact">
              <thead>
                <tr>
                  <th>Status</th>
                  <th>Target</th>
                  <th className="num">Attempts</th>
                  <th>Last result</th>
                </tr>
              </thead>
              <tbody>
                {deliveries.data!.map((d) => (
                  <tr key={d.id}>
                    <td>
                      {d.status === 'delivered' ? (
                        <StatusBadge status="good" label="Delivered" />
                      ) : d.status === 'failed' ? (
                        <StatusBadge status="critical" label="Failed" />
                      ) : (
                        <StatusBadge status="warning" label="Retrying" />
                      )}
                    </td>
                    <td className="mono cell-key">{new URL(d.url).host}</td>
                    <td className="num">
                      {d.attempts}/{d.maxAttempts}
                    </td>
                    <td className="muted small">{d.lastError ?? (d.lastStatus ? `HTTP ${d.lastStatus}` : '—')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      </div>
      {editing !== null && <RuleEditor pid={pid} rule={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </>
  );
}
