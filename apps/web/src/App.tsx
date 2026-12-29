import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router';
import type { ReactNode } from 'react';
import { useMe } from './api/hooks';
import { ProjectLayout } from './components/Layout';
import { Alerts } from './pages/Alerts';
import { Breakdowns } from './pages/Breakdowns';
import { DashboardList, DashboardView } from './pages/Dashboards';
import { Explorer } from './pages/Explorer';
import { Funnels } from './pages/Funnels';
import { Login } from './pages/Login';
import { Overview } from './pages/Overview';
import { Retention } from './pages/Retention';
import { Sessions } from './pages/Sessions';
import { Settings } from './pages/Settings';
import { SharedDashboard } from './pages/SharedDashboard';
import { System } from './pages/System';

function RequireAuth({ children }: { children: ReactNode }) {
  const me = useMe();
  const location = useLocation();
  if (me.isLoading) return <div className="center-page muted">Loading…</div>;
  if (me.error || !me.data) return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  return <>{children}</>;
}

function Home() {
  const me = useMe();
  if (me.isLoading) return null;
  const first = me.data?.projects[0];
  return <Navigate to={first ? `/p/${first.id}/overview` : '/login'} replace />;
}

export function AppRoutes() {
  return (
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route path="/share/:token" element={<SharedDashboard />} />
      <Route path="/" element={<Home />} />
      <Route
        path="/p/:pid"
        element={
          <RequireAuth>
            <ProjectLayout />
          </RequireAuth>
        }
      >
        <Route index element={<Navigate to="overview" replace />} />
        <Route path="overview" element={<Overview />} />
        <Route path="dashboards" element={<DashboardList />} />
        <Route path="dashboards/:id" element={<DashboardView />} />
        <Route path="breakdowns" element={<Breakdowns />} />
        <Route path="funnels" element={<Funnels />} />
        <Route path="retention" element={<Retention />} />
        <Route path="explorer" element={<Explorer />} />
        <Route path="sessions" element={<Sessions />} />
        <Route path="alerts" element={<Alerts />} />
        <Route path="system" element={<System />} />
        <Route path="settings" element={<Settings />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

export function App() {
  return (
    <BrowserRouter basename={import.meta.env.BASE_URL.replace(/\/$/, '') || '/'}>
      <AppRoutes />
    </BrowserRouter>
  );
}
