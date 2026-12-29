/**
 * The demo's API: every route the web app calls, answered in the browser with
 * the same status codes, error messages and response shapes as apps/api.
 * CRUD state lives in DemoStore (localStorage); analytics go to the engine
 * worker. Access rules match the real AccessResolver: members read, owners
 * write, share tokens open aggregate routes of one project only.
 */
import { z } from 'zod';
import {
  alertRuleInputSchema,
  dashboardInputSchema,
  evaluateRule,
  type AlertRule,
  type Annotation,
  type ApiKey,
  type Dashboard,
  type Project,
} from '@driftline/shared';
import type { DemoAlerts } from './alerts';
import type { EngineClient } from './engine-client';
import { DEMO_PASSWORD, DEMO_USER, type DemoStore } from './state';
import {
  annotationBody,
  breakdownQuery,
  eventsQuery,
  funnelBody,
  HttpError,
  keyBody,
  loginBody,
  nameBody,
  parse,
  range,
  readBody,
  retentionQuery,
  sessionsQuery,
  timeseriesQuery,
} from './schemas';

interface Req {
  method: string;
  path: string;
  query: Record<string, string>;
  body: unknown;
  shareToken: string | undefined;
}

type Handler = (req: Req, params: Record<string, string>) => unknown;

const iso = (t: number) => new Date(t).toISOString();

function randomToken(bytes: number): string {
  const a = new Uint8Array(bytes);
  crypto.getRandomValues(a);
  return btoa(String.fromCharCode(...a)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/*
 * Share tokens carry the dashboard itself (base64url JSON plus a random suffix),
 * because there is no server to look them up on: a link opened in another
 * browser still renders. The owner's browser resolves the token from its own
 * state first, so later edits show there; other browsers see the dashboard as
 * it was when it was shared.
 */
const SHARE_PREFIX = 'v1.';

function b64url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function unb64url(text: string): string {
  const bin = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

function shareTokenFor(d: Dashboard): string {
  const payload = { p: d.projectId, i: d.id, n: d.name, d: d.description, r: d.range, w: d.widgets };
  return `${SHARE_PREFIX}${b64url(JSON.stringify(payload))}.${randomToken(6)}`;
}

function decodeShareToken(token: string): Dashboard | null {
  if (!token.startsWith(SHARE_PREFIX)) return null;
  try {
    const body = token.slice(SHARE_PREFIX.length, token.lastIndexOf('.'));
    const raw = JSON.parse(unb64url(body)) as { p: unknown; i: unknown; n: unknown; d: unknown; r: unknown; w: unknown };
    const ids = z.object({ p: z.number().int().positive(), i: z.number().int().positive() }).parse(raw);
    const input = dashboardInputSchema.parse({ name: raw.n, description: raw.d, range: raw.r, widgets: raw.w });
    const at = iso(Date.now());
    return { ...input, id: ids.i, projectId: ids.p, shareToken: token, createdAt: at, updatedAt: at };
  } catch {
    return null;
  }
}

const pidOf = (params: Record<string, string>) => parse(z.object({ pid: z.coerce.number().int().positive() }), params).pid;
const idOf = (params: Record<string, string>) => parse(z.object({ pid: z.coerce.number().int().positive(), id: z.coerce.number().int().positive() }), params);

export class DemoBackend {
  private routes: { method: string; pattern: RegExp; keys: string[]; handler: Handler }[] = [];

  constructor(
    private store: DemoStore,
    private engine: EngineClient,
    private alerts: DemoAlerts,
  ) {
    this.register();
  }

  // ─── Access ──────────────────────────────────────────────────────────────

  private get s() {
    return this.store.state;
  }

  private projects(): Project[] {
    return this.s.projects.map((p) => ({ ...p, role: this.s.role }));
  }

  private requireUser(): number {
    if (!this.s.signedIn) throw new HttpError(401, 'not signed in');
    return DEMO_USER.id;
  }

  /** The dashboard behind a share token: this browser's own, or the one encoded in the token. */
  private sharedDashboard(token: string | undefined): Dashboard | null {
    if (!token) return null;
    const d = this.s.dashboards.find((x) => x.shareToken === token) ?? decodeShareToken(token);
    return d && this.s.projects.some((p) => p.id === d.projectId) ? d : null;
  }

  private shareAccess(req: Req): { projectId: number; dashboardId: number } | null {
    const d = this.sharedDashboard(req.shareToken);
    return d ? { projectId: d.projectId, dashboardId: d.id } : null;
  }

  private read(req: Req, pid: number, allowShare = true): { via: 'session' | 'share'; dashboardId?: number } {
    if (this.s.signedIn && this.s.projects.some((p) => p.id === pid)) return { via: 'session' };
    const share = allowShare ? this.shareAccess(req) : null;
    if (share && share.projectId === pid) return { via: 'share', dashboardId: share.dashboardId };
    const anonymous = !this.s.signedIn && !(allowShare && req.shareToken);
    throw new HttpError(anonymous ? 401 : 404, anonymous ? 'not signed in' : 'project not found');
  }

  private write(pid: number): void {
    this.requireUser();
    if (!this.s.projects.some((p) => p.id === pid)) throw new HttpError(404, 'project not found');
    if (this.s.role !== 'owner') throw new HttpError(403, 'owner role required');
  }

  // ─── Routing ─────────────────────────────────────────────────────────────

  private on(method: string, path: string, handler: Handler): void {
    const keys: string[] = [];
    const pattern = new RegExp(`^${path.replace(/:(\w+)/g, (_, k: string) => (keys.push(k), '([^/]+)'))}$`);
    this.routes.push({ method, pattern, keys, handler });
  }

  async handle(method: string, url: URL, body: unknown, headers: Headers): Promise<Response> {
    const path = url.pathname.replace(/^.*?\/api\//, '/api/');
    const query = Object.fromEntries(url.searchParams);
    const req: Req = { method, path, query, body, shareToken: headers.get('x-share-token') ?? query.share };
    try {
      for (const r of this.routes) {
        if (r.method !== method) continue;
        const m = r.pattern.exec(path);
        if (!m) continue;
        const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1]!)]));
        const result = await r.handler(req, params);
        return result instanceof Response ? result : json(200, result);
      }
      return json(404, { error: `Route ${method}:${path} not found` });
    } catch (err) {
      if (err instanceof HttpError) return json(err.status, { error: err.message });
      console.error('[demo] request failed', err);
      return json(500, { error: 'internal error' });
    }
  }

  private register(): void {
    const created = (body: unknown) => json(201, body);

    // Auth
    this.on('POST', '/api/auth/login', (req) => {
      const b = parse(loginBody, req.body);
      if (b.email !== DEMO_USER.email || b.password !== DEMO_PASSWORD) throw new HttpError(401, 'invalid email or password');
      this.store.update((s) => (s.signedIn = true));
      return { user: DEMO_USER, projects: this.projects() };
    });
    this.on('POST', '/api/auth/logout', () => {
      this.store.update((s) => (s.signedIn = false));
      return { ok: true };
    });
    this.on('GET', '/api/auth/me', () => {
      this.requireUser();
      return { user: DEMO_USER, projects: this.projects() };
    });

    // Projects and keys
    this.on('POST', '/api/projects', (req) => {
      this.requireUser();
      const { name } = parse(nameBody, req.body);
      const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'project';
      const taken = this.s.projects.filter((p) => p.slug === base || p.slug.startsWith(`${base}-`)).length;
      const id = Math.max(...this.s.projects.map((p) => p.id)) + 1;
      const writeKey = `dl_live_${randomToken(24)}`;
      const project = { id, name, slug: taken ? `${base}-${taken + 1}` : base, timezone: 'UTC', createdAt: iso(Date.now()) };
      this.store.update((s) => {
        s.projects.push(project);
        s.keys.push({ id: this.store.id(), projectId: id, label: 'Default write key', prefix: writeKey.slice(0, 12), createdAt: project.createdAt, lastUsedAt: null, revokedAt: null });
      });
      return created({ project: { ...project, role: 'owner' }, writeKey });
    });
    this.on('GET', '/api/projects/:pid/keys', (_req, p) => {
      const pid = pidOf(p);
      this.write(pid);
      return this.s.keys.filter((k) => k.projectId === pid);
    });
    this.on('POST', '/api/projects/:pid/keys', (req, p) => {
      const pid = pidOf(p);
      this.write(pid);
      const { label } = parse(keyBody, req.body);
      const plaintext = `dl_live_${randomToken(24)}`;
      const key: ApiKey = { id: this.store.id(), projectId: pid, label, prefix: plaintext.slice(0, 12), createdAt: iso(Date.now()), lastUsedAt: null, revokedAt: null };
      this.store.update((s) => s.keys.push(key));
      return created({ key, plaintext });
    });
    this.on('DELETE', '/api/projects/:pid/keys/:id', (_req, p) => {
      const { pid, id } = idOf(p);
      this.write(pid);
      const key = this.s.keys.find((k) => k.id === id && k.projectId === pid);
      if (!key) throw new HttpError(404, 'key not found');
      this.store.update(() => (key.revokedAt ??= iso(Date.now())));
      return key;
    });

    // Dashboards and share links
    this.on('GET', '/api/projects/:pid/dashboards', (req, p) => {
      const pid = pidOf(p);
      this.read(req, pid, false);
      return this.s.dashboards.filter((d) => d.projectId === pid).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    });
    this.on('GET', '/api/projects/:pid/dashboards/:id', (req, p) => {
      const { pid, id } = idOf(p);
      const access = this.read(req, pid);
      if (access.via === 'share' && access.dashboardId !== id) throw new HttpError(404, 'dashboard not found');
      const d = access.via === 'share' ? this.sharedDashboard(req.shareToken) : this.s.dashboards.find((x) => x.id === id && x.projectId === pid);
      if (!d) throw new HttpError(404, 'dashboard not found');
      return d;
    });
    this.on('POST', '/api/projects/:pid/dashboards', (req, p) => {
      const pid = pidOf(p);
      this.write(pid);
      const input = parse(dashboardInputSchema, req.body);
      const now = iso(Date.now());
      const d: Dashboard = { ...input, id: this.store.id(), projectId: pid, shareToken: null, createdAt: now, updatedAt: now };
      this.store.update((s) => s.dashboards.push(d));
      return created(d);
    });
    this.on('PUT', '/api/projects/:pid/dashboards/:id', (req, p) => {
      const { pid, id } = idOf(p);
      this.write(pid);
      const input = parse(dashboardInputSchema, req.body);
      const d = this.s.dashboards.find((x) => x.id === id && x.projectId === pid);
      if (!d) throw new HttpError(404, 'dashboard not found');
      this.store.update(() => Object.assign(d, input, { updatedAt: iso(Date.now()) }));
      return d;
    });
    this.on('DELETE', '/api/projects/:pid/dashboards/:id', (_req, p) => {
      const { pid, id } = idOf(p);
      this.write(pid);
      if (!this.s.dashboards.some((x) => x.id === id && x.projectId === pid)) throw new HttpError(404, 'dashboard not found');
      this.store.update((s) => (s.dashboards = s.dashboards.filter((x) => x.id !== id)));
      return { ok: true };
    });
    const setShare = (p: Record<string, string>, enable: boolean) => {
      const { pid, id } = idOf(p);
      this.write(pid);
      const d = this.s.dashboards.find((x) => x.id === id && x.projectId === pid);
      if (!d) throw new HttpError(404, 'dashboard not found');
      this.store.update(() => (d.shareToken = enable ? shareTokenFor(d) : null));
      return d;
    };
    this.on('POST', '/api/projects/:pid/dashboards/:id/share', (_req, p) => setShare(p, true));
    this.on('DELETE', '/api/projects/:pid/dashboards/:id/share', (_req, p) => setShare(p, false));
    this.on('GET', '/api/share/:token', (_req, p) => {
      const { token } = parse(z.object({ token: z.string().min(10).max(16_384) }), p);
      const d = this.sharedDashboard(token);
      const project = d && this.s.projects.find((x) => x.id === d.projectId);
      if (!d || !project) throw new HttpError(404, 'link expired or revoked');
      return { dashboard: { ...d, shareToken: null }, project: { id: project.id, name: project.name } };
    });

    // Analytics
    this.on('GET', '/api/projects/:pid/overview', (req, p) => {
      const pid = pidOf(p);
      this.read(req, pid);
      const r = parse(range, req.query);
      return this.engine.call('overview', { pid, from: r.from, to: r.to });
    });
    this.on('GET', '/api/projects/:pid/timeseries', (req, p) => {
      const pid = pidOf(p);
      this.read(req, pid);
      return this.engine.call('timeseries', { pid, params: parse(timeseriesQuery, req.query) });
    });
    this.on('GET', '/api/projects/:pid/breakdown', (req, p) => {
      const pid = pidOf(p);
      this.read(req, pid);
      return this.engine.call('breakdown', { pid, params: parse(breakdownQuery, req.query) });
    });
    this.on('POST', '/api/projects/:pid/funnel', (req, p) => {
      const pid = pidOf(p);
      this.read(req, pid);
      return this.engine.call('funnel', { pid, params: parse(funnelBody, req.body) });
    });
    this.on('GET', '/api/projects/:pid/retention', (req, p) => {
      const pid = pidOf(p);
      this.read(req, pid);
      const q = parse(retentionQuery, req.query);
      return this.engine.call('retention', { pid, params: { from: q.from, to: q.to, period: q.period, startEvent: q.startEvent ?? null, returnEvent: q.returnEvent ?? null } });
    });
    this.on('GET', '/api/projects/:pid/event-names', (req, p) => {
      const pid = pidOf(p);
      this.read(req, pid);
      const r = parse(range, req.query);
      return this.engine.call('eventNames', { pid, from: r.from, to: r.to });
    });
    // Raw events and sessions: members only, never via share links.
    this.on('GET', '/api/projects/:pid/events', (req, p) => {
      const pid = pidOf(p);
      this.read(req, pid, false);
      return this.engine.call('events', { pid, params: parse(eventsQuery, req.query) });
    });
    this.on('GET', '/api/projects/:pid/events.csv', async (req, p) => {
      const pid = pidOf(p);
      this.read(req, pid, false);
      const q = parse(eventsQuery, req.query);
      const csv = await this.engine.call<string>('eventsCsv', { pid, params: q });
      return new Response(csv, {
        status: 200,
        headers: {
          'content-type': 'text/csv; charset=utf-8',
          'content-disposition': `attachment; filename="events-${pid}-${new Date(q.from).toISOString().slice(0, 10)}.csv"`,
        },
      });
    });
    this.on('GET', '/api/projects/:pid/sessions', (req, p) => {
      const pid = pidOf(p);
      this.read(req, pid, false);
      const q = parse(sessionsQuery, req.query);
      return this.engine.call('sessions', { pid, from: q.from, to: q.to, limit: q.limit, distinctId: q.distinctId });
    });
    this.on('GET', '/api/projects/:pid/sessions/:sid', async (req, p) => {
      const pid = pidOf(p);
      this.read(req, pid, false);
      const { sid } = parse(z.object({ sid: z.string().min(1).max(128) }), p);
      const s = await this.engine.call('session', { pid, sessionId: sid });
      if (!s) throw new HttpError(404, 'session not found');
      return s;
    });
    this.on('GET', '/api/projects/:pid/live', (req, p) => {
      const pid = pidOf(p);
      this.read(req, pid);
      return this.engine.call('live', { pid });
    });

    // Annotations
    this.on('GET', '/api/projects/:pid/annotations', (req, p) => {
      const pid = pidOf(p);
      this.read(req, pid);
      const r = parse(range, req.query);
      return this.s.annotations.filter((a) => a.projectId === pid && a.ts >= r.from && a.ts < r.to).sort((a, b) => a.ts - b.ts);
    });
    this.on('POST', '/api/projects/:pid/annotations', (req, p) => {
      const pid = pidOf(p);
      this.write(pid);
      const b = parse(annotationBody, req.body);
      const a: Annotation = { id: this.store.id(), projectId: pid, ts: b.ts, kind: b.kind, title: b.title, createdAt: iso(Date.now()) };
      this.store.update((s) => s.annotations.push(a));
      return created(a);
    });
    this.on('DELETE', '/api/projects/:pid/annotations/:id', (_req, p) => {
      const { pid, id } = idOf(p);
      this.write(pid);
      if (!this.s.annotations.some((a) => a.id === id && a.projectId === pid)) throw new HttpError(404, 'annotation not found');
      this.store.update((s) => (s.annotations = s.annotations.filter((a) => a.id !== id)));
      return { ok: true };
    });

    // Alerts
    this.on('GET', '/api/projects/:pid/alerts/rules', (req, p) => {
      const pid = pidOf(p);
      this.read(req, pid, false);
      return this.s.rules.filter((r) => r.projectId === pid).sort((a, b) => a.id - b.id);
    });
    this.on('POST', '/api/projects/:pid/alerts/rules', (req, p) => {
      const pid = pidOf(p);
      this.write(pid);
      const b = parse(alertRuleInputSchema, req.body);
      const rule: AlertRule = { ...b, id: this.store.id(), projectId: pid, state: 'ok', lastEvaluatedAt: null, lastValue: null, lastTriggeredAt: null, createdAt: iso(Date.now()) };
      this.store.update((s) => s.rules.push(rule));
      void this.alerts.runCycle();
      return created(rule);
    });
    this.on('PUT', '/api/projects/:pid/alerts/rules/:id', (req, p) => {
      const { pid, id } = idOf(p);
      this.write(pid);
      const b = parse(alertRuleInputSchema, req.body);
      const i = this.s.rules.findIndex((r) => r.id === id && r.projectId === pid);
      if (i < 0) throw new HttpError(404, 'rule not found');
      // Changing the definition resets state so the new condition starts clean.
      const rule: AlertRule = { ...this.s.rules[i]!, ...b, state: 'ok' };
      this.store.update((s) => (s.rules[i] = rule));
      void this.alerts.runCycle();
      return rule;
    });
    this.on('DELETE', '/api/projects/:pid/alerts/rules/:id', (_req, p) => {
      const { pid, id } = idOf(p);
      this.write(pid);
      if (!this.s.rules.some((r) => r.id === id && r.projectId === pid)) throw new HttpError(404, 'rule not found');
      this.store.update((s) => {
        s.rules = s.rules.filter((r) => r.id !== id);
        s.alertEvents = s.alertEvents.filter((e) => e.ruleId !== id);
      });
      return { ok: true };
    });
    this.on('POST', '/api/projects/:pid/alerts/preview', async (req, p) => {
      const pid = pidOf(p);
      this.read(req, pid, false);
      const rule = parse(alertRuleInputSchema, req.body);
      const context = Math.min(48, Math.max(12, Math.ceil(360 / rule.windowMinutes)));
      const { end, windows } = await this.engine.call<{ end: number; windows: number[] }>('ruleWindows', { pid, rule, now: Date.now(), minWindows: context });
      return { end, windowMinutes: rule.windowMinutes, windows, evaluation: evaluateRule(rule, windows) };
    });
    this.on('GET', '/api/projects/:pid/alerts/events', (req, p) => {
      const pid = pidOf(p);
      this.read(req, pid, false);
      const { limit, ruleId } = parse(
        z.object({ limit: z.coerce.number().int().min(1).max(500).default(100), ruleId: z.coerce.number().int().positive().optional() }),
        req.query,
      );
      const ruleIds = new Set(this.s.rules.filter((r) => r.projectId === pid).map((r) => r.id));
      return this.s.alertEvents.filter((e) => ruleIds.has(e.ruleId) && (ruleId === undefined || e.ruleId === ruleId)).slice(0, limit);
    });
    this.on('GET', '/api/projects/:pid/alerts/deliveries', (_req, p) => {
      const pid = pidOf(p);
      this.write(pid);
      const events = new Set(this.s.alertEvents.filter((e) => this.s.rules.some((r) => r.id === e.ruleId && r.projectId === pid)).map((e) => e.id));
      return this.s.deliveries.filter((d) => events.has(d.alertEventId));
    });
    this.on('GET', '/api/projects/:pid/notifications', (req, p) => {
      const pid = pidOf(p);
      this.read(req, pid, false);
      const items = this.s.notifications.filter((n) => n.projectId === pid);
      return { unread: items.filter((n) => n.readAt === null).length, items: items.slice(0, 50) };
    });
    this.on('POST', '/api/projects/:pid/notifications/read', (req, p) => {
      const pid = pidOf(p);
      this.read(req, pid, false);
      const { ids } = parse(readBody, req.body ?? {});
      let updated = 0;
      this.store.update((s) => {
        for (const n of s.notifications) {
          if (n.projectId !== pid || n.readAt !== null || (ids && !ids.includes(n.id))) continue;
          n.readAt = iso(Date.now());
          updated++;
        }
      });
      return { updated };
    });

    // System health (simulated: there is no pipeline in the browser)
    this.on('GET', '/api/system/health', () => {
      this.requireUser();
      return this.engine.call('system');
    });
  }
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8' } });
}
