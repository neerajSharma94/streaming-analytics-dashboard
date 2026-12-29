import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { RANGE_PRESETS, type DashboardInput, type RangePreset, type Widget, type WidgetInput } from '@driftline/shared';
import { useDashboard, useDashboards, useDeleteDashboard, useEventNames, useMe, useSaveDashboard, useShareDashboard } from '../api/hooks';
import { PageHeader } from '../components/Layout';
import { TimeRangePicker } from '../components/TimeRangePicker';
import { WidgetView } from '../components/Widgets';
import { Card, CopyField, EmptyState, ErrorNote, EventInput, Modal } from '../components/ui';
import { relative } from '../lib/format';
import { useTimeRange } from '../lib/time';

export function DashboardList() {
  const pid = Number(useParams().pid);
  const list = useDashboards(pid);
  const save = useSaveDashboard(pid);
  const navigate = useNavigate();
  return (
    <>
      <PageHeader title="Dashboards" description="Saved collections of panels. Share any of them as a read-only link.">
        <button
          type="button"
          className="btn btn-primary"
          onClick={() =>
            save.mutate(
              { d: { name: 'Untitled dashboard', range: '24h', widgets: [{ type: 'live', id: 'live', title: 'Live events / sec', span: 12 }] } },
              { onSuccess: (d) => navigate(`/p/${pid}/dashboards/${d.id}?edit=1`) },
            )
          }
        >
          New dashboard
        </button>
      </PageHeader>
      <ErrorNote error={list.error} />
      {list.data?.length === 0 && <EmptyState title="No dashboards yet" />}
      <div className="grid cols-3">
        {(list.data ?? []).map((d) => (
          <Link key={d.id} to={`/p/${pid}/dashboards/${d.id}`} className="card dashboard-card">
            <div className="card-body">
              <h2 className="card-title">{d.name}</h2>
              <p className="card-subtitle">{d.description || `${d.widgets.length} panels`}</p>
              <div className="dashboard-card-meta">
                <span>{d.widgets.length} panels</span>
                <span>updated {relative(d.updatedAt)}</span>
                {d.shareToken && <span className="chip">shared</span>}
              </div>
            </div>
          </Link>
        ))}
      </div>
    </>
  );
}

const WIDGET_TYPES = [
  { value: 'kpi', label: 'Number' },
  { value: 'timeseries', label: 'Time series' },
  { value: 'breakdown', label: 'Top values' },
  { value: 'funnel', label: 'Funnel' },
  { value: 'live', label: 'Live events' },
] as const;

function AddWidget({ pid, onAdd, onClose }: { pid: number; onAdd: (w: Widget) => void; onClose: () => void }) {
  const [type, setType] = useState<Widget['type']>('timeseries');
  const [title, setTitle] = useState('');
  const [event, setEvent] = useState('');
  const [metric, setMetric] = useState('events');
  const [dimension, setDimension] = useState('path');
  const [steps, setSteps] = useState('view_product, add_to_cart, purchase');
  const names = useEventNames(pid, { from: Date.now() - 7 * 86_400_000, to: Date.now() });
  const id = `w${Date.now().toString(36)}`;
  const build = (): WidgetInput => {
    const t = title.trim() || WIDGET_TYPES.find((w) => w.value === type)!.label;
    const ev = event.trim() || null;
    switch (type) {
      case 'kpi':
        return { type, id, title: t, metric: metric as 'events' | 'users' | 'sessions', event: ev, span: 3 };
      case 'timeseries':
        return { type, id, title: t, metric: metric === 'users' ? 'users' : 'events', event: ev, span: 6 };
      case 'breakdown':
        return { type, id, title: t, dimension: dimension as 'path', event: ev, limit: 8, span: 6 };
      case 'funnel':
        return { type, id, title: t, steps: steps.split(',').map((s) => s.trim()).filter(Boolean).slice(0, 8), span: 6 };
      case 'live':
        return { type, id, title: t, span: 6 };
    }
  };
  return (
    <Modal open onClose={onClose} title="Add panel">
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          onAdd(build() as Widget);
        }}
      >
        <label className="field">
          <span className="field-label">Type</span>
          <select className="input" value={type} onChange={(e) => setType(e.target.value as Widget['type'])}>
            {WIDGET_TYPES.map((w) => (
              <option key={w.value} value={w.value}>
                {w.label}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span className="field-label">Title</span>
          <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Panel title" />
        </label>
        {(type === 'kpi' || type === 'timeseries') && (
          <label className="field">
            <span className="field-label">Metric</span>
            <select className="input" value={metric} onChange={(e) => setMetric(e.target.value)}>
              <option value="events">Events</option>
              <option value="users">Unique users</option>
              {type === 'kpi' && <option value="sessions">Sessions</option>}
            </select>
          </label>
        )}
        {type === 'breakdown' && (
          <label className="field">
            <span className="field-label">Dimension</span>
            <select className="input" value={dimension} onChange={(e) => setDimension(e.target.value)}>
              {['path', 'referrer', 'country', 'device', 'browser', 'os'].map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
          </label>
        )}
        {type !== 'funnel' && type !== 'live' && <EventInput label="Event" value={event} onChange={setEvent} names={(names.data ?? []).map((n) => n.name)} />}
        {type === 'funnel' && (
          <label className="field">
            <span className="field-label">Steps (comma separated)</span>
            <input className="input" value={steps} onChange={(e) => setSteps(e.target.value)} />
          </label>
        )}
        <footer className="modal-footer">
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary">
            Add panel
          </button>
        </footer>
      </form>
    </Modal>
  );
}

export function DashboardGrid({ widgets, pid, range, edit, onChange }: { widgets: Widget[]; pid: number; range: { from: number; to: number }; edit?: boolean; onChange?: (w: Widget[]) => void }) {
  const move = (i: number, by: number) => {
    const n = [...widgets];
    const j = i + by;
    if (j < 0 || j >= n.length) return;
    [n[i], n[j]] = [n[j]!, n[i]!];
    onChange?.(n);
  };
  return (
    <div className="dash-grid">
      {widgets.map((w, i) => (
        <div key={w.id} className="dash-cell" style={{ gridColumn: `span ${w.span}` }}>
          {edit && (
            <div className="dash-cell-tools">
              <button type="button" className="btn btn-ghost btn-xs" onClick={() => move(i, -1)} aria-label="Move earlier">
                ←
              </button>
              <button type="button" className="btn btn-ghost btn-xs" onClick={() => move(i, 1)} aria-label="Move later">
                →
              </button>
              <select
                className="input input-xs"
                value={w.span}
                aria-label="Width"
                onChange={(e) => onChange?.(widgets.map((x) => (x.id === w.id ? { ...x, span: Number(e.target.value) } : x)))}
              >
                {[3, 4, 6, 8, 12].map((s) => (
                  <option key={s} value={s}>
                    {s}/12
                  </option>
                ))}
              </select>
              <button type="button" className="btn btn-ghost btn-xs danger" onClick={() => onChange?.(widgets.filter((x) => x.id !== w.id))} aria-label="Remove panel">
                ✕
              </button>
            </div>
          )}
          <WidgetView w={w} pid={pid} range={range} />
        </div>
      ))}
    </div>
  );
}

export function DashboardView() {
  const { pid: p, id: idParam } = useParams();
  const pid = Number(p);
  const id = Number(idParam);
  const dash = useDashboard(pid, id);
  const [params, setParams] = useSearchParams();
  const save = useSaveDashboard(pid);
  const share = useShareDashboard(pid);
  const remove = useDeleteDashboard(pid);
  const navigate = useNavigate();
  const { data: me } = useMe();
  const owner = me?.projects.find((x) => x.id === pid)?.role === 'owner';
  const edit = params.get('edit') === '1' && owner;
  const [draft, setDraft] = useState<DashboardInput | null>(null);
  const [adding, setAdding] = useState(false);
  const [sharing, setSharing] = useState(false);
  const hasRange = params.has('range') || params.has('from');
  const { range } = useTimeRange((dash.data?.range ?? '24h') as RangePreset);

  useEffect(() => {
    if (dash.data && edit) setDraft({ name: dash.data.name, description: dash.data.description, range: dash.data.range, widgets: dash.data.widgets });
    if (!edit) setDraft(null);
  }, [dash.data, edit]);

  if (dash.error) return <ErrorNote error={dash.error} />;
  if (!dash.data) return null;
  const d = dash.data;
  const widgets = (draft?.widgets as Widget[] | undefined) ?? d.widgets;
  const setEdit = (on: boolean) =>
    setParams(
      (x) => {
        if (on) x.set('edit', '1');
        else x.delete('edit');
        return x;
      },
      { replace: true },
    );
  const shareUrl = d.shareToken ? `${window.location.origin}${import.meta.env.BASE_URL}share/${d.shareToken}` : null;

  return (
    <>
      <PageHeader title={edit ? 'Editing dashboard' : d.name} description={edit ? undefined : d.description || undefined}>
        {!edit && <TimeRangePicker defaultPreset={(dash.data?.range ?? '24h') as RangePreset} />}
        {owner && !edit && (
          <>
            <button type="button" className="btn btn-secondary" onClick={() => setSharing(true)}>
              {d.shareToken ? 'Shared' : 'Share'}
            </button>
            <button type="button" className="btn btn-secondary" onClick={() => setEdit(true)}>
              Edit
            </button>
          </>
        )}
        {edit && draft && (
          <>
            <button type="button" className="btn btn-secondary" onClick={() => setAdding(true)}>
              Add panel
            </button>
            <button type="button" className="btn btn-ghost" onClick={() => setEdit(false)}>
              Cancel
            </button>
            <button type="button" className="btn btn-primary" disabled={save.isPending} onClick={() => save.mutate({ id, d: draft }, { onSuccess: () => setEdit(false) })}>
              Save
            </button>
          </>
        )}
      </PageHeader>
      {edit && draft && (
        <Card className="edit-meta">
          <div className="field-row">
            <label className="field">
              <span className="field-label">Name</span>
              <input className="input" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
            </label>
            <label className="field">
              <span className="field-label">Description</span>
              <input className="input" value={draft.description ?? ''} onChange={(e) => setDraft({ ...draft, description: e.target.value })} />
            </label>
            <label className="field field-narrow">
              <span className="field-label">Default range</span>
              <select className="input" value={draft.range} onChange={(e) => setDraft({ ...draft, range: e.target.value as RangePreset })}>
                {(Object.keys(RANGE_PRESETS) as RangePreset[]).map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              className="btn btn-ghost danger"
              onClick={() => {
                if (confirm('Delete this dashboard?')) remove.mutate(id, { onSuccess: () => navigate(`/p/${pid}/dashboards`) });
              }}
            >
              Delete dashboard
            </button>
          </div>
        </Card>
      )}
      {!hasRange && !edit && <p className="muted small">Showing this dashboard’s default range ({d.range}).</p>}
      <DashboardGrid widgets={widgets} pid={pid} range={range} edit={edit} onChange={(w) => draft && setDraft({ ...draft, widgets: w })} />
      {adding && draft && (
        <AddWidget
          pid={pid}
          onClose={() => setAdding(false)}
          onAdd={(w) => {
            setDraft({ ...draft, widgets: [...(draft.widgets as Widget[]), w] });
            setAdding(false);
          }}
        />
      )}
      {sharing && (
        <Modal open onClose={() => setSharing(false)} title="Share dashboard">
          <div className="stack">
            <p className="muted">
              Anyone with the link can view this dashboard’s panels (read-only, no raw events or user ids). Revoking or regenerating the link disables the old one immediately.
            </p>
            {shareUrl ? (
              <>
                <CopyField value={shareUrl} label="Share link" />
                <div className="modal-footer">
                  <button type="button" className="btn btn-ghost danger" onClick={() => share.mutate({ id, enable: false })}>
                    Revoke link
                  </button>
                  <button type="button" className="btn btn-secondary" onClick={() => share.mutate({ id, enable: true })}>
                    Regenerate
                  </button>
                </div>
              </>
            ) : (
              <button type="button" className="btn btn-primary" onClick={() => share.mutate({ id, enable: true })}>
                Create share link
              </button>
            )}
            <ErrorNote error={share.error} />
          </div>
        </Modal>
      )}
    </>
  );
}
