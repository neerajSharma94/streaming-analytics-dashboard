import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { num, signedPct } from '../lib/format';

export function Card({
  title,
  subtitle,
  actions,
  children,
  className = '',
  loading,
  tableView,
}: {
  title?: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  /** Refetch keeps the frame: dim the previous render instead of flashing a skeleton. */
  loading?: boolean;
  /** When provided, the card offers a chart/table toggle. */
  tableView?: ReactNode;
}) {
  const [asTable, setAsTable] = useState(false);
  return (
    <section className={`card ${className}`}>
      {(title || actions || tableView) && (
        <header className="card-header">
          <div>
            {title && <h2 className="card-title">{title}</h2>}
            {subtitle && <p className="card-subtitle">{subtitle}</p>}
          </div>
          <div className="card-actions">
            {actions}
            {tableView && (
              <button type="button" className="btn btn-ghost btn-xs" onClick={() => setAsTable((v) => !v)} aria-pressed={asTable}>
                {asTable ? 'Chart' : 'Table'}
              </button>
            )}
          </div>
        </header>
      )}
      <div className={`card-body${loading ? ' is-refetching' : ''}`}>{asTable && tableView ? tableView : children}</div>
    </section>
  );
}

export function Delta({ change, upIsGood = true }: { change: number | null | undefined; upIsGood?: boolean }) {
  if (change === null || change === undefined || !Number.isFinite(change)) return <span className="delta delta-flat">—</span>;
  const dir = Math.abs(change) < 0.5 ? 'flat' : change > 0 ? 'up' : 'down';
  const good = dir === 'flat' ? null : (dir === 'up') === upIsGood;
  return (
    <span className={`delta ${good === null ? 'delta-flat' : good ? 'delta-good' : 'delta-bad'}`}>
      <span aria-hidden="true">{dir === 'up' ? '↑' : dir === 'down' ? '↓' : '→'}</span> {signedPct(change)}
    </span>
  );
}

export function StatTile({
  label,
  value,
  change,
  upIsGood = true,
  hint,
  trend,
}: {
  label: string;
  value: string;
  change?: number | null;
  upIsGood?: boolean;
  hint?: string;
  trend?: number[];
}) {
  return (
    <div className="stat-tile">
      <div className="stat-label">{label}</div>
      <div className="stat-value">{value}</div>
      <div className="stat-foot">
        {change !== undefined && <Delta change={change} upIsGood={upIsGood} />}
        {hint && <span className="stat-hint">{hint}</span>}
      </div>
      {trend && trend.length > 1 && <Sparkline values={trend} className="stat-spark" />}
    </div>
  );
}

/** 2px line sparkline in the de-emphasis ink with the latest point in the accent. */
export function Sparkline({ values, className = '', height = 28 }: { values: number[]; className?: string; height?: number }) {
  const w = 120;
  const max = Math.max(1, ...values);
  const step = values.length > 1 ? w / (values.length - 1) : w;
  const pts = values.map((v, i) => `${(i * step).toFixed(1)},${(height - 3 - (v / max) * (height - 6)).toFixed(1)}`);
  const last = pts.at(-1)?.split(',') ?? ['0', '0'];
  return (
    <svg className={`sparkline ${className}`} viewBox={`-4 0 ${w + 8} ${height}`} preserveAspectRatio="none" aria-hidden="true">
      <polyline points={pts.join(' ')} fill="none" stroke="var(--text-tertiary)" strokeWidth="1.5" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
      <circle cx={last[0]} cy={last[1]} r="3" fill="var(--series-1)" stroke="var(--surface-1)" strokeWidth="1.5" />
    </svg>
  );
}

export type Status = 'good' | 'warning' | 'serious' | 'critical' | 'neutral';
const STATUS_ICON: Record<Status, string> = { good: '✓', warning: '!', serious: '!', critical: '✕', neutral: '–' };

/** Status color never alone: always icon + label. */
export function StatusBadge({ status, label }: { status: Status; label: string }) {
  return (
    <span className={`status status-${status}`}>
      <span className="status-icon" aria-hidden="true">
        {STATUS_ICON[status]}
      </span>
      {label}
    </span>
  );
}

export interface BarItem {
  key: string;
  label: ReactNode;
  value: number;
  secondary?: string;
  onClick?: () => void;
}

/** Ranked bars: one series → one color; value printed at the bar's row end. */
export function BarList({ items, total, empty = 'No data in this range' }: { items: BarItem[]; total?: number; empty?: string }) {
  if (items.length === 0) return <div className="empty-inline">{empty}</div>;
  const max = Math.max(...items.map((i) => i.value), 1);
  return (
    <ul className="bar-list">
      {items.map((i) => {
        const Inner = (
          <>
            <div className="bar-row-top">
              <span className="bar-label">{i.label}</span>
              <span className="bar-value">
                {num(i.value)}
                {total ? <span className="bar-share">{((i.value / total) * 100).toFixed(1)}%</span> : null}
              </span>
            </div>
            <div className="bar-track">
              <div className="bar-fill" style={{ width: `${Math.max(0.5, (i.value / max) * 100)}%` }} />
            </div>
          </>
        );
        return (
          <li key={i.key} title={i.secondary}>
            {i.onClick ? (
              <button type="button" className="bar-row bar-row-button" onClick={i.onClick}>
                {Inner}
              </button>
            ) : (
              <div className="bar-row">{Inner}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (v: T) => void;
  label: string;
}) {
  return (
    <div className="segmented" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" role="radio" aria-checked={o.value === value} className={o.value === value ? 'active' : ''} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function EmptyState({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty-state">
      <svg width="40" height="40" viewBox="0 0 40 40" aria-hidden="true">
        <path d="M6 28c5 0 5-12 10-12s5 8 10 8 4-12 8-12" fill="none" stroke="var(--text-tertiary)" strokeWidth="2.5" strokeLinecap="round" />
      </svg>
      <h3>{title}</h3>
      {children && <div className="empty-body">{children}</div>}
    </div>
  );
}

export function ErrorNote({ error }: { error: unknown }) {
  if (!error) return null;
  return (
    <div className="error-note" role="alert">
      <StatusBadge status="critical" label="Error" /> {(error as Error).message ?? String(error)}
    </div>
  );
}

/** Text input with a datalist of known event names (free text still allowed). */
export function EventInput({
  value,
  onChange,
  names,
  placeholder = 'Any event',
  label,
  allowEmpty = true,
}: {
  value: string;
  onChange: (v: string) => void;
  names: string[];
  placeholder?: string;
  label: string;
  allowEmpty?: boolean;
}) {
  const id = useId();
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      <input
        className="input"
        list={id}
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        required={!allowEmpty}
      />
      <datalist id={id}>
        {names.map((n) => (
          <option key={n} value={n} />
        ))}
      </datalist>
    </label>
  );
}

export function Drawer({ open, onClose, title, children }: { open: boolean; onClose: () => void; title: ReactNode; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    ref.current?.focus();
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="drawer-backdrop" onClick={onClose}>
      <div className="drawer" role="dialog" aria-modal="true" aria-label={typeof title === 'string' ? title : 'Details'} ref={ref} tabIndex={-1} onClick={(e) => e.stopPropagation()}>
        <header className="drawer-header">
          <h2>{title}</h2>
          <button type="button" className="btn btn-ghost btn-icon" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </header>
        <div className="drawer-body">{children}</div>
      </div>
    </div>
  );
}

export function Modal({ open, onClose, title, children, wide }: { open: boolean; onClose: () => void; title: string; children: ReactNode; wide?: boolean }) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className={`modal${wide ? ' modal-wide' : ''}`} role="dialog" aria-modal="true" aria-label={title} onMouseDown={(e) => e.stopPropagation()}>
        <header className="modal-header">
          <h2>{title}</h2>
          <button type="button" className="btn btn-ghost btn-icon" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </header>
        <div className="modal-body">{children}</div>
      </div>
    </div>
  );
}

export function CopyField({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="copy-field">
      <input className="input mono" readOnly value={value} aria-label={label} onFocus={(e) => e.target.select()} />
      <button
        type="button"
        className="btn btn-secondary"
        onClick={() => {
          void navigator.clipboard?.writeText(value).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          });
        }}
      >
        {copied ? 'Copied' : 'Copy'}
      </button>
    </div>
  );
}
