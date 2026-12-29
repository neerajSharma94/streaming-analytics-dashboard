import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  AlertEvent,
  AlertRule,
  AlertRuleInput,
  Annotation,
  ApiKey,
  BreakdownResponse,
  Dashboard,
  DashboardInput,
  EventsPage,
  FunnelResponse,
  Notification,
  Project,
  RetentionResponse,
  RuleEvaluation,
  SessionTimeline,
  SystemHealth,
  TimeseriesResponse,
  User,
} from '@driftline/shared';
import { completeBuckets } from '../lib/series';
import { api, qs } from './client';

export interface Me {
  user: User;
  projects: Project[];
}

export interface OverviewStats {
  events: number;
  pageviews: number;
  visitors: number;
  sessions: number;
  bounceRate: number | null;
  avgSessionSeconds: number | null;
}

export interface OverviewResponse {
  current: OverviewStats;
  previous: OverviewStats;
  change: Record<keyof OverviewStats, number | null>;
}

export interface SessionSummary {
  sessionId: string;
  distinctId: string;
  startedAt: number;
  durationSeconds: number;
  events: number;
  pageviews: number;
  entryPath: string | null;
  exitPath: string | null;
  country: string | null;
  device: string | null;
  referrer: string | null;
}

export interface Range {
  from: number;
  to: number;
}

const keep = { placeholderData: keepPreviousData } as const;

export function useMe() {
  return useQuery({ queryKey: ['me'], queryFn: () => api<Me>('/auth/me'), retry: false, staleTime: 60_000 });
}

export function useLogin() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { email: string; password: string }) => api<Me>('/auth/login', { method: 'POST', json: body }),
    onSuccess: (me) => qc.setQueryData(['me'], me),
  });
}

export function useLogout() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api('/auth/logout', { method: 'POST', json: {} }),
    onSuccess: () => qc.clear(),
  });
}

export function useOverview(pid: number, r: Range) {
  return useQuery({ queryKey: ['overview', pid, r], queryFn: () => api<OverviewResponse>(`/projects/${pid}/overview${qs({ ...r })}`), ...keep });
}

export interface TimeseriesOpts {
  metric?: 'events' | 'users' | 'sessions';
  events?: string[];
  filter?: string;
  compare?: boolean;
  interval?: string;
  /** Drop partial buckets at either end (for charts). */
  complete?: boolean;
}

const selectComplete = (d: TimeseriesResponse) => completeBuckets(d);

export function useTimeseries(pid: number, r: Range, o: TimeseriesOpts = {}) {
  return useQuery({
    queryKey: ['timeseries', pid, r, o],
    queryFn: () =>
      api<TimeseriesResponse>(
        `/projects/${pid}/timeseries${qs({ ...r, metric: o.metric, events: o.events?.join(','), filter: o.filter, compare: o.compare ? 1 : undefined, interval: o.interval })}`,
      ),
    ...keep,
    // Charts hide buckets that are still filling (see completeBuckets); totals don't.
    ...(o.complete ? { select: selectComplete } : {}),
  });
}

export function useBreakdown(pid: number, r: Range, o: { dimension: string; event?: string; limit?: number; filter?: string }) {
  return useQuery({
    queryKey: ['breakdown', pid, r, o],
    queryFn: () => api<BreakdownResponse>(`/projects/${pid}/breakdown${qs({ ...r, ...o })}`),
    ...keep,
  });
}

export function useFunnel(pid: number, r: Range, steps: string[], windowMinutes: number) {
  return useQuery({
    queryKey: ['funnel', pid, r, steps, windowMinutes],
    queryFn: () => api<FunnelResponse>(`/projects/${pid}/funnel`, { method: 'POST', json: { ...r, steps, windowMinutes } }),
    enabled: steps.length >= 2,
    ...keep,
  });
}

export function useRetention(pid: number, r: Range, o: { period: 'day' | 'week'; startEvent?: string; returnEvent?: string }) {
  return useQuery({
    queryKey: ['retention', pid, r, o],
    queryFn: () => api<RetentionResponse>(`/projects/${pid}/retention${qs({ ...r, ...o })}`),
    ...keep,
  });
}

export function useEventNames(pid: number, r: Range) {
  return useQuery({
    queryKey: ['event-names', pid, Math.floor(r.from / 3_600_000), Math.floor(r.to / 600_000)],
    queryFn: () => api<{ name: string; count: number }[]>(`/projects/${pid}/event-names${qs({ ...r })}`),
    staleTime: 60_000,
    ...keep,
  });
}

export function useSession(pid: number, sessionId: string | null) {
  return useQuery({
    queryKey: ['session', pid, sessionId],
    queryFn: () => api<SessionTimeline>(`/projects/${pid}/sessions/${encodeURIComponent(sessionId!)}`),
    enabled: sessionId !== null,
  });
}

export function useSessions(pid: number, r: Range, distinctId?: string) {
  return useQuery({
    queryKey: ['sessions', pid, r, distinctId],
    queryFn: () => api<SessionSummary[]>(`/projects/${pid}/sessions${qs({ ...r, limit: 100, distinctId })}`),
    ...keep,
  });
}

export function fetchEvents(pid: number, params: Record<string, string | number | undefined>) {
  return api<EventsPage>(`/projects/${pid}/events${qs(params)}`);
}

export function useAnnotations(pid: number, r: Range) {
  return useQuery({
    queryKey: ['annotations', pid, Math.floor(r.from / 60_000), Math.floor(r.to / 60_000)],
    queryFn: () => api<Annotation[]>(`/projects/${pid}/annotations${qs({ ...r })}`),
    ...keep,
  });
}

export function useCreateAnnotation(pid: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (a: { ts: number; kind: Annotation['kind']; title: string }) => api<Annotation>(`/projects/${pid}/annotations`, { method: 'POST', json: a }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['annotations', pid] }),
  });
}

export function useDeleteAnnotation(pid: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => api(`/projects/${pid}/annotations/${id}`, { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['annotations', pid] }),
  });
}

// Alerts
export function useRules(pid: number) {
  return useQuery({ queryKey: ['rules', pid], queryFn: () => api<AlertRule[]>(`/projects/${pid}/alerts/rules`), refetchInterval: 10_000 });
}

export function useSaveRule(pid: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, rule }: { id?: number; rule: AlertRuleInput }) =>
      id ? api<AlertRule>(`/projects/${pid}/alerts/rules/${id}`, { method: 'PUT', json: rule }) : api<AlertRule>(`/projects/${pid}/alerts/rules`, { method: 'POST', json: rule }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['rules', pid] }),
  });
}

export function useDeleteRule(pid: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => api(`/projects/${pid}/alerts/rules/${id}`, { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['rules', pid] }),
  });
}

export interface RulePreview {
  end: number;
  windowMinutes: number;
  windows: number[];
  evaluation: RuleEvaluation;
}

export function useRulePreview(pid: number, rule: AlertRuleInput | null) {
  return useQuery({
    queryKey: ['rule-preview', pid, rule],
    queryFn: () => api<RulePreview>(`/projects/${pid}/alerts/preview`, { method: 'POST', json: rule }),
    enabled: rule !== null,
    retry: false,
    ...keep,
  });
}

export function useAlertEvents(pid: number) {
  return useQuery({ queryKey: ['alert-events', pid], queryFn: () => api<AlertEvent[]>(`/projects/${pid}/alerts/events?limit=100`), refetchInterval: 10_000 });
}

export interface Delivery {
  id: number;
  alertEventId: number;
  url: string;
  status: 'pending' | 'delivered' | 'failed';
  attempts: number;
  maxAttempts: number;
  lastStatus: number | null;
  lastError: string | null;
  nextAttemptAt: string;
  deliveredAt: string | null;
  createdAt: string;
}

export function useDeliveries(pid: number, enabled: boolean) {
  return useQuery({ queryKey: ['deliveries', pid], queryFn: () => api<Delivery[]>(`/projects/${pid}/alerts/deliveries`), enabled, refetchInterval: 10_000 });
}

export function useNotifications(pid: number) {
  return useQuery({
    queryKey: ['notifications', pid],
    queryFn: () => api<{ unread: number; items: Notification[] }>(`/projects/${pid}/notifications`),
    refetchInterval: 30_000,
  });
}

export function useMarkRead(pid: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (ids?: number[]) => api(`/projects/${pid}/notifications/read`, { method: 'POST', json: ids ? { ids } : {} }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['notifications', pid] }),
  });
}

// Dashboards
export function useDashboards(pid: number) {
  return useQuery({ queryKey: ['dashboards', pid], queryFn: () => api<Dashboard[]>(`/projects/${pid}/dashboards`) });
}

export function useDashboard(pid: number, id: number) {
  return useQuery({ queryKey: ['dashboard', pid, id], queryFn: () => api<Dashboard>(`/projects/${pid}/dashboards/${id}`) });
}

export function useSaveDashboard(pid: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, d }: { id?: number; d: DashboardInput }) =>
      id ? api<Dashboard>(`/projects/${pid}/dashboards/${id}`, { method: 'PUT', json: d }) : api<Dashboard>(`/projects/${pid}/dashboards`, { method: 'POST', json: d }),
    onSuccess: (d) => {
      qc.setQueryData(['dashboard', pid, d.id], d);
      void qc.invalidateQueries({ queryKey: ['dashboards', pid] });
    },
  });
}

export function useDeleteDashboard(pid: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => api(`/projects/${pid}/dashboards/${id}`, { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['dashboards', pid] }),
  });
}

export function useShareDashboard(pid: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, enable }: { id: number; enable: boolean }) =>
      api<Dashboard>(`/projects/${pid}/dashboards/${id}/share`, enable ? { method: 'POST', json: {} } : { method: 'DELETE' }),
    onSuccess: (d) => {
      qc.setQueryData(['dashboard', pid, d.id], d);
      void qc.invalidateQueries({ queryKey: ['dashboards', pid] });
    },
  });
}

// Projects & keys
export function useKeys(pid: number) {
  return useQuery({ queryKey: ['keys', pid], queryFn: () => api<ApiKey[]>(`/projects/${pid}/keys`) });
}

export function useCreateKey(pid: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (label: string) => api<{ key: ApiKey; plaintext: string }>(`/projects/${pid}/keys`, { method: 'POST', json: { label } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['keys', pid] }),
  });
}

export function useRevokeKey(pid: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => api(`/projects/${pid}/keys/${id}`, { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['keys', pid] }),
  });
}

export function useCreateProject() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (name: string) => api<{ project: Project; writeKey: string }>('/projects', { method: 'POST', json: { name } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['me'] }),
  });
}

export function useSystemHealth() {
  return useQuery({ queryKey: ['system'], queryFn: () => api<SystemHealth>('/system/health'), refetchInterval: 5000, ...keep });
}
