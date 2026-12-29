import { useEffect, useRef, useState } from 'react';
import { RANGE_PRESETS, type RangePreset } from '@driftline/shared';
import { PRESET_LABELS, useTimeRange } from '../lib/time';
import { dateTime } from '../lib/format';

function toLocalInput(ts: number): string {
  const d = new Date(ts - new Date(ts).getTimezoneOffset() * 60_000);
  return d.toISOString().slice(0, 16);
}

/** Preset rows first (nobody fights a calendar for "last 7 days"); custom range behind a hairline. */
export function TimeRangePicker({ presets, defaultPreset = '24h' }: { presets?: RangePreset[]; defaultPreset?: RangePreset }) {
  const { range, setPreset, setCustom } = useTimeRange(defaultPreset);
  const [open, setOpen] = useState(false);
  const [from, setFrom] = useState(toLocalInput(range.from));
  const [to, setTo] = useState(toLocalInput(range.to));
  const ref = useRef<HTMLDivElement>(null);
  const list = presets ?? (Object.keys(RANGE_PRESETS) as RangePreset[]);

  useEffect(() => {
    if (!open) return;
    setFrom(toLocalInput(range.from));
    setTo(toLocalInput(range.to));
    const onDoc = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('keydown', onKey);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const label = range.preset ? PRESET_LABELS[range.preset] : `${dateTime(range.from)} – ${dateTime(range.to)}`;
  return (
    <div className="range-picker" ref={ref}>
      <button type="button" className="btn btn-secondary range-button" aria-haspopup="listbox" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
          <rect x="2" y="3" width="12" height="11" rx="2" fill="none" stroke="currentColor" strokeWidth="1.5" />
          <path d="M2 6.5h12M5 1.5v3M11 1.5v3" stroke="currentColor" strokeWidth="1.5" />
        </svg>
        <span>{label}</span>
      </button>
      {open && (
        <div className="popover range-popover" role="listbox" aria-label="Time range">
          {list.map((p) => (
            <button
              key={p}
              type="button"
              role="option"
              aria-selected={range.preset === p}
              className="range-option"
              onClick={() => {
                setPreset(p);
                setOpen(false);
              }}
            >
              <span className="check" aria-hidden="true">
                {range.preset === p ? '✓' : ''}
              </span>
              {PRESET_LABELS[p]}
            </button>
          ))}
          <form
            className="range-custom"
            onSubmit={(e) => {
              e.preventDefault();
              const f = new Date(from).getTime();
              const t = new Date(to).getTime();
              if (Number.isFinite(f) && Number.isFinite(t) && t > f) {
                setCustom(f, t);
                setOpen(false);
              }
            }}
          >
            <div className="range-custom-title">Custom range</div>
            <label>
              From <input type="datetime-local" className="input" value={from} onChange={(e) => setFrom(e.target.value)} />
            </label>
            <label>
              To <input type="datetime-local" className="input" value={to} onChange={(e) => setTo(e.target.value)} />
            </label>
            <button type="submit" className="btn btn-primary btn-sm">
              Apply
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
