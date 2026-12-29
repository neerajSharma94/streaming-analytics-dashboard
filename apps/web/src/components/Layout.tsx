import { useEffect, useRef, useState, type ReactNode } from 'react';
import { NavLink, Outlet, useLocation, useNavigate, useParams, useSearchParams } from 'react-router';
import type { Notification } from '@driftline/shared';
import { useLogout, useMarkRead, useMe, useNotifications } from '../api/hooks';
import { LiveProvider, useLive } from '../live/LiveProvider';
import { relative } from '../lib/format';
import { useTheme, type ThemeSetting } from '../lib/theme';
import { StatusBadge, type Status } from './ui';

const NAV = [
  { to: 'overview', label: 'Overview', icon: 'M3 13h4v5H3zM8 8h4v10H8zM13 3h4v15h-4z' },
  { to: 'dashboards', label: 'Dashboards', icon: 'M3 3h6v7H3zM11 3h6v4h-6zM11 9h6v8h-6zM3 12h6v5H3z' },
  { to: 'breakdowns', label: 'Breakdowns', icon: 'M3 5h14M3 10h10M3 15h6' },
  { to: 'funnels', label: 'Funnels', icon: 'M3 4h14l-5 6v6l-4 2v-8z' },
  { to: 'retention', label: 'Retention', icon: 'M3 3h4v4H3zM8 3h4v4H8zM13 3h4v4h-4zM3 8h4v4H3zM8 8h4v4H8zM3 13h4v4H3z' },
  { to: 'explorer', label: 'Events', icon: 'M4 4h12M4 8h12M4 12h8M4 16h5' },
  { to: 'sessions', label: 'Sessions', icon: 'M10 3a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM10 6v4l3 2' },
  { to: 'alerts', label: 'Alerts', icon: 'M10 3a5 5 0 0 0-5 5v3l-2 3h14l-2-3V8a5 5 0 0 0-5-5zM8 16a2 2 0 0 0 4 0' },
] as const;

const NAV_BOTTOM = [
  { to: 'system', label: 'System health', icon: 'M2 10h4l2-5 4 10 2-5h4' },
  { to: 'settings', label: 'Settings', icon: 'M10 7a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM10 2v3M10 15v3M2 10h3M15 10h3M4.3 4.3l2.1 2.1M13.6 13.6l2.1 2.1M4.3 15.7l2.1-2.1M13.6 6.4l2.1-2.1' },
] as const;

function Icon({ d }: { d: string }) {
  return (
    <svg width="18" height="18" viewBox="0 0 20 20" aria-hidden="true">
      <path d={d} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}

export function Logo() {
  return (
    <span className="logo">
      <svg width="26" height="26" viewBox="0 0 32 32" aria-hidden="true">
        <rect width="32" height="32" rx="8" fill="var(--series-1)" />
        <path d="M6 21c3.5 0 3.5-8 7-8s3.5 6 7 6 3-9 6-9" fill="none" stroke="#fff" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <span className="logo-text">Driftline</span>
    </span>
  );
}

function LiveBadge() {
  const { connected, snapshot } = useLive();
  return (
    <span className={`live-badge${connected ? ' on' : ''}`} title={connected ? 'Live stream connected' : 'Reconnecting…'}>
      <span className="live-dot" aria-hidden="true" />
      {connected ? `${snapshot?.activeUsers5m ?? 0} online` : 'Offline'}
    </span>
  );
}

const SEVERITY_STATUS: Record<Notification['severity'], Status> = { info: 'neutral', warning: 'warning', critical: 'critical', resolved: 'good' };
const SEVERITY_LABEL: Record<Notification['severity'], string> = { info: 'Info', warning: 'Anomaly', critical: 'Firing', resolved: 'Resolved' };

function NotificationsBell({ projectId }: { projectId: number }) {
  const { data } = useNotifications(projectId);
  const markRead = useMarkRead(projectId);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [open]);
  const unread = data?.unread ?? 0;
  return (
    <div className="bell" ref={ref}>
      <button type="button" className="btn btn-ghost btn-icon" aria-label={`Notifications (${unread} unread)`} onClick={() => setOpen((v) => !v)}>
        <Icon d="M10 3a5 5 0 0 0-5 5v3l-2 3h14l-2-3V8a5 5 0 0 0-5-5zM8 16a2 2 0 0 0 4 0" />
        {unread > 0 && <span className="bell-count">{unread > 99 ? '99+' : unread}</span>}
      </button>
      {open && (
        <div className="popover bell-popover">
          <div className="bell-head">
            <strong>Notifications</strong>
            {unread > 0 && (
              <button type="button" className="btn btn-ghost btn-xs" onClick={() => markRead.mutate(undefined)}>
                Mark all read
              </button>
            )}
          </div>
          {(data?.items.length ?? 0) === 0 ? (
            <div className="empty-inline">No notifications yet</div>
          ) : (
            <ul className="bell-list">
              {data!.items.map((n) => (
                <li key={n.id} className={n.readAt ? '' : 'unread'}>
                  <StatusBadge status={SEVERITY_STATUS[n.severity]} label={SEVERITY_LABEL[n.severity]} />
                  <div className="bell-title">{n.title}</div>
                  <div className="bell-body">{n.body}</div>
                  <div className="bell-time">{relative(n.createdAt)}</div>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

function Toasts() {
  const { lastNotification } = useLive();
  const [toasts, setToasts] = useState<Notification[]>([]);
  useEffect(() => {
    if (!lastNotification) return;
    setToasts((t) => [...t.filter((x) => x.id !== lastNotification.id), lastNotification].slice(-3));
    const id = setTimeout(() => setToasts((t) => t.filter((x) => x.id !== lastNotification.id)), 8000);
    return () => clearTimeout(id);
  }, [lastNotification]);
  return (
    <div className="toasts" aria-live="polite">
      {toasts.map((n) => (
        <div key={n.id} className={`toast toast-${n.severity}`} role="status">
          <StatusBadge status={SEVERITY_STATUS[n.severity]} label={SEVERITY_LABEL[n.severity]} />
          <div>
            <div className="toast-title">{n.title}</div>
            <div className="toast-body">{n.body}</div>
          </div>
          <button type="button" className="btn btn-ghost btn-icon btn-xs" aria-label="Dismiss" onClick={() => setToasts((t) => t.filter((x) => x.id !== n.id))}>
            ✕
          </button>
        </div>
      ))}
    </div>
  );
}

function ThemeToggle() {
  const { setting, setSetting } = useTheme();
  const next: Record<ThemeSetting, ThemeSetting> = { system: 'light', light: 'dark', dark: 'system' };
  const label = { system: 'System theme', light: 'Light theme', dark: 'Dark theme' }[setting];
  return (
    <button type="button" className="btn btn-ghost btn-icon" onClick={() => setSetting(next[setting])} aria-label={`${label} (click to change)`} title={label}>
      {setting === 'dark' ? (
        <Icon d="M15 12.5A6 6 0 0 1 7.5 5a6 6 0 1 0 7.5 7.5z" />
      ) : setting === 'light' ? (
        <Icon d="M10 6a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM10 1v2M10 17v2M1 10h2M17 10h2M3.6 3.6l1.4 1.4M15 15l1.4 1.4M3.6 16.4 5 15M15 5l1.4-1.4" />
      ) : (
        <Icon d="M3 4h14v9H3zM7 17h6M10 13v4" />
      )}
    </button>
  );
}

export function PageHeader({ title, description, children }: { title: string; description?: string; children?: ReactNode }) {
  return (
    <div className="page-header">
      <div>
        <h1>{title}</h1>
        {description && <p className="page-description">{description}</p>}
      </div>
      {children && <div className="page-controls">{children}</div>}
    </div>
  );
}

export function ProjectLayout() {
  const { pid } = useParams();
  const projectId = Number(pid);
  const { data: me } = useMe();
  const logout = useLogout();
  const navigate = useNavigate();
  const location = useLocation();
  const [params] = useSearchParams();
  const [navOpen, setNavOpen] = useState(false);
  const project = me?.projects.find((p) => p.id === projectId);

  useEffect(() => setNavOpen(false), [location.pathname]);

  // Keep the time range when switching sections.
  const range = params.get('range') ? `?range=${params.get('range')}` : params.get('from') ? `?from=${params.get('from')}&to=${params.get('to')}` : '';

  if (me && !project) {
    const first = me.projects[0];
    return first ? <RedirectTo to={`/p/${first.id}/overview`} /> : <div className="center-page">No projects available.</div>;
  }

  return (
    <LiveProvider projectId={projectId}>
      <div className={`app-shell${navOpen ? ' nav-open' : ''}`}>
        <aside className="sidebar">
          <div className="sidebar-top">
            <Logo />
          </div>
          <label className="project-switcher">
            <span className="visually-hidden">Project</span>
            <select
              className="input"
              value={projectId}
              onChange={(e) => navigate(`/p/${e.target.value}${location.pathname.replace(/^\/p\/\d+/, '')}${range}`)}
            >
              {me?.projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <nav className="nav" aria-label="Main">
            {NAV.map((n) => (
              <NavLink key={n.to} to={`/p/${projectId}/${n.to}${range}`} className={({ isActive }) => `nav-link${isActive ? ' active' : ''}`}>
                <Icon d={n.icon} />
                {n.label}
              </NavLink>
            ))}
          </nav>
          <nav className="nav nav-bottom" aria-label="Administration">
            {NAV_BOTTOM.map((n) => (
              <NavLink key={n.to} to={`/p/${projectId}/${n.to}${range}`} className={({ isActive }) => `nav-link${isActive ? ' active' : ''}`}>
                <Icon d={n.icon} />
                {n.label}
              </NavLink>
            ))}
            <div className="user-row">
              <span className="avatar" aria-hidden="true">
                {me?.user.name.slice(0, 1) ?? '?'}
              </span>
              <span className="user-name">{me?.user.name}</span>
              <button
                type="button"
                className="btn btn-ghost btn-xs"
                onClick={() => logout.mutate(undefined, { onSuccess: () => navigate('/login') })}
              >
                Sign out
              </button>
            </div>
          </nav>
        </aside>
        <div className="main">
          <header className="topbar">
            <button type="button" className="btn btn-ghost btn-icon nav-toggle" aria-label="Open navigation" onClick={() => setNavOpen((v) => !v)}>
              <Icon d="M3 5h14M3 10h14M3 15h14" />
            </button>
            <div className="topbar-project">{project?.name}</div>
            <div className="topbar-right">
              <LiveBadge />
              <NotificationsBell projectId={projectId} />
              <ThemeToggle />
            </div>
          </header>
          <main className="content">
            <Outlet />
          </main>
        </div>
        <div className="nav-scrim" onClick={() => setNavOpen(false)} />
        <Toasts />
      </div>
    </LiveProvider>
  );
}

function RedirectTo({ to }: { to: string }) {
  const navigate = useNavigate();
  useEffect(() => {
    void navigate(to, { replace: true });
  }, [navigate, to]);
  return null;
}
