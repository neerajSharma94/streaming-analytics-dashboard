import { useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import type { Annotation } from '@driftline/shared';
import { useAnnotations, useCreateAnnotation, useCreateKey, useCreateProject, useDeleteAnnotation, useKeys, useMe, useRevokeKey } from '../api/hooks';
import { PageHeader } from '../components/Layout';
import { Card, CopyField, ErrorNote, StatusBadge } from '../components/ui';
import { dateTime, relative } from '../lib/format';

function toLocalInput(ts: number): string {
  return new Date(ts - new Date(ts).getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

export function Settings() {
  const pid = Number(useParams().pid);
  const { data: me } = useMe();
  const project = me?.projects.find((p) => p.id === pid);
  const owner = project?.role === 'owner';
  const keys = useKeys(pid);
  const createKey = useCreateKey(pid);
  const revoke = useRevokeKey(pid);
  const [label, setLabel] = useState('');
  const [newKey, setNewKey] = useState<string | null>(null);
  const range = { from: Date.now() - 90 * 86_400_000, to: Date.now() + 86_400_000 };
  const annotations = useAnnotations(pid, range);
  const createAnn = useCreateAnnotation(pid);
  const delAnn = useDeleteAnnotation(pid);
  const [ann, setAnn] = useState<{ title: string; kind: Annotation['kind']; ts: string }>({ title: '', kind: 'deploy', ts: toLocalInput(Date.now()) });
  const createProject = useCreateProject();
  const [projectName, setProjectName] = useState('');
  const [created, setCreated] = useState<{ id: number; key: string } | null>(null);
  const navigate = useNavigate();
  // The demo has no ingest server: show the address of a locally running stack.
  const ingestUrl = import.meta.env.VITE_DEMO === '1' ? 'http://localhost:8400/v1/batch' : `${window.location.protocol}//${window.location.hostname}:8400/v1/batch`;

  return (
    <>
      <PageHeader title="Settings" description={project ? `${project.name} · ${project.slug}` : undefined} />
      <div className="grid cols-2">
        <Card title="Write keys" subtitle="Used by SDKs and servers to send events. Only a hash is stored.">
          <ErrorNote error={keys.error} />
          {newKey && (
            <div className="callout">
              <strong>Copy this key now: it won’t be shown again.</strong>
              <CopyField value={newKey} label="New write key" />
            </div>
          )}
          <table className="table compact">
            <thead>
              <tr>
                <th>Label</th>
                <th>Key</th>
                <th>Last used</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {(keys.data ?? []).map((k) => (
                <tr key={k.id}>
                  <td>{k.label}</td>
                  <td className="mono">{k.prefix}…</td>
                  <td className="muted">{k.revokedAt ? <StatusBadge status="neutral" label="Revoked" /> : k.lastUsedAt ? relative(k.lastUsedAt) : 'never'}</td>
                  <td className="row-actions">
                    {owner && !k.revokedAt && (
                      <button type="button" className="btn btn-ghost btn-xs danger" onClick={() => confirm('Revoke this key? Clients using it will get 401.') && revoke.mutate(k.id)}>
                        Revoke
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {owner && (
            <form
              className="inline-form"
              onSubmit={(e) => {
                e.preventDefault();
                if (label.trim()) createKey.mutate(label.trim(), { onSuccess: (r) => (setNewKey(r.plaintext), setLabel('')) });
              }}
            >
              <input className="input" value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Key label, e.g. iOS app" aria-label="Key label" />
              <button type="submit" className="btn btn-secondary" disabled={!label.trim()}>
                Create key
              </button>
            </form>
          )}
        </Card>
        <Card title="Send your first event" subtitle="Batch endpoint: up to 500 events or 1 MB per request">
          <pre className="code">{`curl -X POST ${ingestUrl} \\
  -H "x-api-key: <write key>" \\
  -H "content-type: application/json" \\
  -d '{"batch":[{"type":"page","anonymousId":"a-123",
    "messageId":"6f1c…","context":{"page":{"path":"/pricing"}}},
    {"event":"signup","userId":"u-42","properties":{"plan":"pro"}}]}'`}</pre>
          <p className="muted small">
            Send a stable <code>messageId</code> per event: retries are deduplicated end to end. Responses: 202 accepted (with per-event rejections), 401 bad key, 429 rate-limited and 503 backpressure (both with
            Retry-After).
          </p>
        </Card>
      </div>
      <div className="grid cols-2">
        <Card title="Annotations" subtitle="Deploys and incidents appear as markers on every time-series chart">
          {owner && (
            <form
              className="inline-form wrap"
              onSubmit={(e) => {
                e.preventDefault();
                if (!ann.title.trim()) return;
                createAnn.mutate({ title: ann.title.trim(), kind: ann.kind, ts: new Date(ann.ts).getTime() }, { onSuccess: () => setAnn({ ...ann, title: '' }) });
              }}
            >
              <select className="input input-auto" value={ann.kind} onChange={(e) => setAnn({ ...ann, kind: e.target.value as Annotation['kind'] })} aria-label="Kind">
                <option value="deploy">Deploy</option>
                <option value="incident">Incident</option>
                <option value="note">Note</option>
              </select>
              <input className="input" value={ann.title} onChange={(e) => setAnn({ ...ann, title: e.target.value })} placeholder="v2.4.0 checkout redesign" aria-label="Title" />
              <input className="input input-auto" type="datetime-local" value={ann.ts} onChange={(e) => setAnn({ ...ann, ts: e.target.value })} aria-label="Time" />
              <button type="submit" className="btn btn-secondary">
                Add
              </button>
            </form>
          )}
          <ul className="annotation-list">
            {(annotations.data ?? [])
              .slice()
              .reverse()
              .map((a) => (
                <li key={a.id}>
                  <span className={`annotation-chip annotation-${a.kind}`}>{a.kind}</span>
                  <span className="grow">{a.title}</span>
                  <span className="muted small">{dateTime(a.ts)}</span>
                  {owner && (
                    <button type="button" className="btn btn-ghost btn-xs" onClick={() => delAnn.mutate(a.id)} aria-label={`Delete ${a.title}`}>
                      ✕
                    </button>
                  )}
                </li>
              ))}
            {annotations.data?.length === 0 && <li className="muted">No annotations yet.</li>}
          </ul>
        </Card>
        <Card title="New project" subtitle="Each project has its own data, keys, dashboards and alerts">
          {created ? (
            <div className="stack">
              <div className="callout">
                <strong>Project created. Its write key (shown once):</strong>
                <CopyField value={created.key} label="Write key" />
              </div>
              <button type="button" className="btn btn-primary" onClick={() => navigate(`/p/${created.id}/overview`)}>
                Open project
              </button>
            </div>
          ) : (
            <form
              className="inline-form"
              onSubmit={(e) => {
                e.preventDefault();
                if (projectName.trim()) createProject.mutate(projectName.trim(), { onSuccess: (r) => setCreated({ id: r.project.id, key: r.writeKey }) });
              }}
            >
              <input className="input" value={projectName} onChange={(e) => setProjectName(e.target.value)} placeholder="Project name" aria-label="Project name" />
              <button type="submit" className="btn btn-secondary" disabled={!projectName.trim()}>
                Create project
              </button>
            </form>
          )}
          <ErrorNote error={createProject.error} />
        </Card>
      </div>
    </>
  );
}
