import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { Project } from '@driftline/shared';
import type { IncidentWindow } from './engine/world';
import type { DemoStore } from './state';

export interface DemoController {
  store: DemoStore;
  setRole: (role: Project['role']) => void;
  triggerIncident: (type: IncidentWindow['type']) => void;
  activeIncident: () => IncidentWindow | null;
  reset: () => void;
}

const REPO = 'https://github.com/neerajSharma94/streaming-analytics-dashboard';

const INCIDENT_OPTIONS: { type: IncidentWindow['type']; label: string; hint: string }[] = [
  { type: 'spike', label: 'Traffic spike', hint: '×4 traffic for 3 min. Opens the last hour; “Pageview traffic anomaly” fires within two minutes.' },
  { type: 'errors', label: 'Checkout errors', hint: '60% of checkouts fail for 5 min. Opens Alerts; “Checkout errors spike” fires within a few minutes.' },
  { type: 'outage', label: 'Outage', hint: 'Traffic drops to a third for 3 min. Opens the last hour; the anomaly rule fires on the drop.' },
];

const LABEL: Record<IncidentWindow['type'], string> = { spike: 'Traffic spike', errors: 'Checkout errors', outage: 'Outage' };

function useNowTick(active: boolean): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!active) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [active]);
  return now;
}

/** The demo banner and its controls (role, incidents, reset). Rendered in its own root, outside the app. */
export function DemoBar({ controller }: { controller: DemoController }) {
  const { store } = controller;
  useSyncExternalStore(
    (fn) => store.subscribe(fn),
    () => store.version,
  );
  const s = store.state;
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<IncidentWindow['type'] | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const incident = controller.activeIncident();
  const now = useNowTick(open || incident !== null);
  const left = incident ? Math.max(0, Math.ceil((incident.until - now) / 1000)) : 0;

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const dismissed = s.bannerDismissed;
  return (
    <div className={`demo-bar${dismissed ? ' collapsed' : ''}`} ref={ref}>
      {open && (
        <div className="demo-panel" role="dialog" aria-label="Demo controls">
          <div className="demo-panel-section">
            <div className="demo-panel-title">Signed in as</div>
            <div className="demo-segmented" role="radiogroup" aria-label="Role">
              {(['owner', 'viewer'] as const).map((role) => (
                <button key={role} type="button" role="radio" aria-checked={s.role === role} className={s.role === role ? 'on' : ''} onClick={() => controller.setRole(role)}>
                  {role === 'owner' ? 'Owner' : 'Viewer'}
                </button>
              ))}
            </div>
            <p className="demo-hint">{s.role === 'owner' ? 'Can edit alerts, dashboards, keys and annotations.' : 'Read-only: edit controls disappear and writes return 403.'}</p>
          </div>
          <div className="demo-panel-section">
            <div className="demo-panel-title">Trigger an incident on Acme Storefront</div>
            <div className="demo-incidents">
              {INCIDENT_OPTIONS.map((o) => (
                <button
                  key={o.type}
                  type="button"
                  className="demo-incident"
                  disabled={incident !== null}
                  onClick={() => {
                    setBusy(o.type);
                    controller.triggerIncident(o.type);
                    setTimeout(() => setBusy(null), 600);
                  }}
                >
                  <strong>{busy === o.type ? 'Started' : o.label}</strong>
                  <span>{o.hint}</span>
                </button>
              ))}
            </div>
            {incident && (
              <p className="demo-hint" role="status">
                {LABEL[incident.type]} running, {Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')} left. Watch the charts, then the alert toast.
              </p>
            )}
          </div>
          <div className="demo-panel-section demo-panel-foot">
            <a href={`${REPO}#live-demo`} target="_blank" rel="noreferrer">
              What is simulated?
            </a>
            <button
              type="button"
              className="demo-reset"
              onClick={() => {
                if (confirm('Reset the demo? Your alerts, dashboards, annotations and keys go back to the defaults.')) controller.reset();
              }}
            >
              Reset demo data
            </button>
          </div>
        </div>
      )}
      <div className="demo-pill">
        <span className={`demo-dot${incident ? ' incident' : ''}`} aria-hidden="true" />
        {!dismissed && (
          <span className="demo-text">
            Live demo: runs entirely in your browser with simulated traffic.{' '}
            <a href={`${REPO}#quick-start`} target="_blank" rel="noreferrer">
              Run the full stack
            </a>
          </span>
        )}
        <button type="button" className="demo-toggle" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          {dismissed ? 'Demo' : 'Demo controls'}
          {incident ? ` · ${left}s` : ''}
        </button>
        {!dismissed && (
          <button type="button" className="demo-close" aria-label="Dismiss demo banner" onClick={() => store.update((st) => (st.bannerDismissed = true))}>
            ✕
          </button>
        )}
      </div>
    </div>
  );
}
