import { useEffect, useMemo, useRef, useState } from 'react';
import type { EventRow, SessionTimeline as Timeline } from '@driftline/shared';
import { useSession } from '../api/hooks';
import { capitalize, countryName, dateTime, duration, eventLabel, flag, timeOnly } from '../lib/format';
import { Drawer, ErrorNote } from './ui';

const SPEEDS = [1, 4, 16] as const;

function offset(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 60) return `+${s}s`;
  return `+${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
}

function EventProps({ e }: { e: EventRow }) {
  const entries = Object.entries(e.properties ?? {}).filter(([k]) => !k.startsWith('$'));
  if (entries.length === 0) return null;
  return (
    <div className="prop-chips">
      {entries.slice(0, 6).map(([k, v]) => (
        <span key={k} className="chip">
          <span className="chip-key">{k}</span> {String(v)}
        </span>
      ))}
    </div>
  );
}

/**
 * Session replay timeline: every event of one visit on a time axis, with a
 * scrubber you can play back at 1×/4×/16× to watch the path unfold (entry →
 * product → cart → checkout), plus the full ordered list.
 */
function Replay({ s }: { s: Timeline }) {
  const span = Math.max(1000, s.endedAt - s.startedAt);
  const [t, setT] = useState(span);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<(typeof SPEEDS)[number]>(4);
  const raf = useRef<number | null>(null);
  const listRef = useRef<HTMLOListElement>(null);

  useEffect(() => {
    if (!playing) return;
    let last = performance.now();
    const step = (now: number) => {
      const dt = (now - last) * speed;
      last = now;
      setT((prev) => {
        const next = prev + dt;
        if (next >= span) {
          setPlaying(false);
          return span;
        }
        return next;
      });
      raf.current = requestAnimationFrame(step);
    };
    raf.current = requestAnimationFrame(step);
    return () => {
      if (raf.current) cancelAnimationFrame(raf.current);
    };
  }, [playing, speed, span]);

  const visible = useMemo(() => s.events.filter((e) => e.ts - s.startedAt <= t), [s, t]);
  const current = visible.at(-1);

  useEffect(() => {
    if (!playing) return;
    listRef.current?.querySelector('.tl-item.current')?.scrollIntoView({ block: 'nearest' });
  }, [current?.messageId, playing]);

  return (
    <div className="replay">
      <div className="replay-controls">
        <button
          type="button"
          className="btn btn-primary btn-sm"
          onClick={() => {
            if (!playing && t >= span) setT(0);
            setPlaying((p) => !p);
          }}
        >
          {playing ? 'Pause' : t >= span ? 'Replay' : 'Play'}
        </button>
        <div className="segmented" role="radiogroup" aria-label="Playback speed">
          {SPEEDS.map((sp) => (
            <button key={sp} type="button" role="radio" aria-checked={speed === sp} className={speed === sp ? 'active' : ''} onClick={() => setSpeed(sp)}>
              {sp}×
            </button>
          ))}
        </div>
        <span className="replay-clock mono">
          {offset(t)} / {offset(span)}
        </span>
      </div>
      <div className="replay-track" aria-hidden="true">
        <div className="replay-progress" style={{ width: `${(t / span) * 100}%` }} />
        {s.events.map((e) => (
          <span
            key={e.messageId}
            className={`replay-tick${e.name === '$pageview' ? ' page' : ''}${e.ts - s.startedAt <= t ? ' seen' : ''}`}
            style={{ left: `${((e.ts - s.startedAt) / span) * 100}%` }}
          />
        ))}
      </div>
      <input
        type="range"
        className="replay-range"
        min={0}
        max={span}
        value={t}
        aria-label="Scrub session"
        onChange={(e) => {
          setPlaying(false);
          setT(Number(e.target.value));
        }}
      />
      <div className="replay-now">
        {current ? (
          <>
            <span className="muted">Now on</span> <span className="mono">{current.path ?? '—'}</span> · <strong>{eventLabel(current.name)}</strong>
          </>
        ) : (
          <span className="muted">Session starting…</span>
        )}
      </div>
      <ol className="timeline" ref={listRef}>
        {s.events.map((e) => {
          const seen = e.ts - s.startedAt <= t;
          return (
            <li key={e.messageId} className={`tl-item${e.name === '$pageview' ? ' tl-page' : ''}${seen ? '' : ' tl-future'}${e === current ? ' current' : ''}`}>
              <span className="tl-time mono">{offset(e.ts - s.startedAt)}</span>
              <span className="tl-dot" aria-hidden="true" />
              <div className="tl-content">
                <div>
                  <strong>{eventLabel(e.name)}</strong> {e.path && <span className="mono muted">{e.path}</span>}
                </div>
                <EventProps e={e} />
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

export function SessionDrawer({ projectId, sessionId, onClose }: { projectId: number; sessionId: string | null; onClose: () => void }) {
  const q = useSession(projectId, sessionId);
  const s = q.data;
  return (
    <Drawer open={sessionId !== null} onClose={onClose} title="Session timeline">
      <ErrorNote error={q.error} />
      {q.isLoading && <div className="empty-inline">Loading session…</div>}
      {s && (
        <>
          <dl className="session-meta">
            <div>
              <dt>User</dt>
              <dd className="mono">{s.distinctId}</dd>
            </div>
            <div>
              <dt>Started</dt>
              <dd>{dateTime(s.startedAt)}</dd>
            </div>
            <div>
              <dt>Duration</dt>
              <dd>{duration((s.endedAt - s.startedAt) / 1000)}</dd>
            </div>
            <div>
              <dt>Events</dt>
              <dd>{s.events.length}</dd>
            </div>
            <div>
              <dt>Location</dt>
              <dd>
                {flag(s.country)} {countryName(s.country)}
              </dd>
            </div>
            <div>
              <dt>Device</dt>
              <dd>
                {capitalize(s.device)} · {s.browser} · {s.os}
              </dd>
            </div>
            <div>
              <dt>Source</dt>
              <dd>{s.referrer ?? '(direct)'}</dd>
            </div>
            <div>
              <dt>Ended</dt>
              <dd>{timeOnly(s.endedAt, true)}</dd>
            </div>
          </dl>
          <Replay key={s.sessionId} s={s} />
        </>
      )}
    </Drawer>
  );
}
