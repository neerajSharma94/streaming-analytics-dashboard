import { useEffect, useMemo, useRef, useState } from 'react';
import uPlot, { type AlignedData, type Options } from 'uplot';
import 'uplot/dist/uPlot.min.css';
import type { Annotation } from '@driftline/shared';
import { cssVar, useTheme } from '../lib/theme';
import { num, timeOnly, dateTime } from '../lib/format';

export interface ChartSeries {
  label: string;
  values: (number | null)[];
  /** CSS variable holding the series color, e.g. --series-1. */
  color: string;
  /** Comparison series are drawn as a thinner dashed line in a muted ink. */
  comparison?: boolean;
  fill?: boolean;
}

export interface TimeChartProps {
  timestamps: number[];
  series: ChartSeries[];
  height?: number;
  kind?: 'line' | 'bars';
  yFormat?: (v: number) => string;
  annotations?: Annotation[];
  threshold?: { value: number; label: string } | null;
  /** Show seconds in the tooltip time (live charts). */
  seconds?: boolean;
  ariaLabel: string;
  onSelectRange?: (from: number, to: number) => void;
}

interface Hover {
  left: number;
  top: number;
  idx: number;
}

interface Marker {
  x: number;
  a: Annotation;
}

const ANNOTATION_GLYPH: Record<Annotation['kind'], string> = { deploy: '▲', incident: '!', note: '•' };

/**
 * uPlot wrapper: one y-axis (always), 2px lines, a 10% area wash, hairline
 * grid, crosshair snapping to the nearest timestamp with one tooltip for all
 * series, optional dashed reference line, annotation markers, and drag-to-zoom.
 * Colors come from CSS variables so light/dark each use their own validated steps.
 */
const Y_INCRS = [1, 2, 5].flatMap((m) => [1, 10, 100, 1e3, 1e4, 1e5, 1e6, 1e7, 1e8].map((p) => m * p)).sort((a, b) => a - b);

export function TimeChart({
  timestamps,
  series,
  height = 260,
  kind = 'line',
  yFormat = num,
  annotations,
  threshold,
  seconds,
  ariaLabel,
  onSelectRange,
}: TimeChartProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const plotRef = useRef<uPlot | null>(null);
  const [hover, setHover] = useState<Hover | null>(null);
  const [markers, setMarkers] = useState<Marker[]>([]);
  const [width, setWidth] = useState(0);
  // Left edge of the plotting area (after the y-axis), for HTML overlays.
  const [overLeft, setOverLeft] = useState(52);
  const { resolved } = useTheme();
  const thresholdRef = useRef(threshold);
  thresholdRef.current = threshold;
  const annotationsRef = useRef(annotations);
  annotationsRef.current = annotations;
  const onSelectRef = useRef(onSelectRange);
  onSelectRef.current = onSelectRange;

  const data = useMemo<AlignedData>(
    () => [timestamps.map((t) => t / 1000), ...series.map((s) => s.values)] as AlignedData,
    [timestamps, series],
  );

  // Observe width.
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => setWidth(Math.floor(entry!.contentRect.width)));
    ro.observe(el);
    setWidth(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  const seriesKey = series.map((s) => `${s.label}|${s.color}|${s.comparison ? 1 : 0}`).join(',');

  // (Re)create the plot when structure or theme changes.
  useEffect(() => {
    const el = wrapRef.current;
    if (!el || width === 0) return;
    const ink2 = cssVar('--text-secondary');
    const grid = cssVar('--grid');
    const axis = cssVar('--axis');
    const font = `11px ${cssVar('--font-sans') || 'system-ui'}`;

    const updateMarkers = (u: uPlot) => {
      setOverLeft(u.over.offsetLeft);
      const list = annotationsRef.current ?? [];
      setMarkers(
        list
          .map((a) => ({ a, x: u.valToPos(a.ts / 1000, 'x') }))
          .filter((m) => Number.isFinite(m.x) && m.x >= 0 && m.x <= u.bbox.width / devicePixelRatio),
      );
    };

    const opts: Options = {
      width,
      height,
      padding: [12, 8, 0, 0],
      legend: { show: false },
      cursor: {
        y: false,
        points: { size: 8, width: 2, stroke: cssVar('--surface-1') },
        drag: { x: Boolean(onSelectRef.current), y: false, setScale: false },
        focus: { prox: 30 },
      },
      select: { show: Boolean(onSelectRef.current), left: 0, top: 0, width: 0, height: 0 },
      scales: { x: { time: true }, y: { range: (_u, min, max) => [Math.min(0, min), max <= 0 ? 1 : max * 1.12] } },
      axes: [
        { stroke: ink2, font, grid: { show: false }, ticks: { stroke: axis, width: 1, size: 4 }, border: { show: true, stroke: axis, width: 1 } },
        {
          stroke: ink2,
          font,
          size: 52,
          grid: { stroke: grid, width: 1 },
          ticks: { show: false },
          // Whole-number steps only: every series here is a count, a rate or
          // milliseconds, and fractional ticks would round to duplicate labels.
          incrs: Y_INCRS,
          values: (_u, vals) => vals.map((v) => yFormat(v)),
        },
      ],
      series: [
        {},
        ...series.map((s) => {
          const color = s.comparison ? cssVar('--text-tertiary') : cssVar(s.color);
          return {
            label: s.label,
            stroke: color,
            width: s.comparison ? 1.5 : 2,
            dash: s.comparison ? [5, 4] : undefined,
            fill: kind === 'bars' ? color : s.fill && !s.comparison ? `${color}1a` : undefined,
            points: { show: false },
            spanGaps: false,
            ...(kind === 'bars'
              ? { paths: uPlot.paths.bars!({ size: [0.72, 24], radius: 0.2, align: 0 }), width: 0 }
              : {}),
          };
        }),
      ],
      hooks: {
        setCursor: [
          (u) => {
            const idx = u.cursor.idx;
            if (idx === null || idx === undefined || u.cursor.left === undefined || u.cursor.left < 0) setHover(null);
            else setHover({ idx, left: u.cursor.left, top: u.cursor.top ?? 0 });
          },
        ],
        setSelect: [
          (u) => {
            if (!onSelectRef.current || u.select.width < 8) return;
            const from = u.posToVal(u.select.left, 'x') * 1000;
            const to = u.posToVal(u.select.left + u.select.width, 'x') * 1000;
            u.setSelect({ left: 0, top: 0, width: 0, height: 0 }, false);
            onSelectRef.current(from, to);
          },
        ],
        draw: [
          (u) => {
            const ctx = u.ctx;
            const t = thresholdRef.current;
            // Reference line: dashed, secondary ink, full width, over bars and under nothing.
            if (t) {
              const y = u.valToPos(t.value, 'y', true);
              ctx.save();
              ctx.strokeStyle = ink2;
              ctx.lineWidth = 1.5 * devicePixelRatio;
              ctx.setLineDash([6 * devicePixelRatio, 4 * devicePixelRatio]);
              ctx.beginPath();
              ctx.moveTo(u.bbox.left, y);
              ctx.lineTo(u.bbox.left + u.bbox.width, y);
              ctx.stroke();
              ctx.restore();
            }
            // Annotation rules: hairlines behind the marker flags rendered in HTML.
            for (const a of annotationsRef.current ?? []) {
              const x = u.valToPos(a.ts / 1000, 'x', true);
              if (x < u.bbox.left || x > u.bbox.left + u.bbox.width) continue;
              ctx.save();
              ctx.strokeStyle = cssVar(a.kind === 'incident' ? '--status-critical' : '--text-tertiary');
              ctx.globalAlpha = 0.7;
              ctx.lineWidth = devicePixelRatio;
              ctx.beginPath();
              ctx.moveTo(x, u.bbox.top);
              ctx.lineTo(x, u.bbox.top + u.bbox.height);
              ctx.stroke();
              ctx.restore();
            }
          },
        ],
        ready: [updateMarkers],
        setSize: [updateMarkers],
        setScale: [(u, key) => key === 'x' && updateMarkers(u)],
      },
    };
    plotRef.current?.destroy();
    const plot = new uPlot(opts, data, el.querySelector<HTMLElement>('.chart-canvas')!);
    plotRef.current = plot;
    return () => {
      plot.destroy();
      plotRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seriesKey, width, height, kind, resolved]);

  // Push new data without rebuilding the plot.
  useEffect(() => {
    const p = plotRef.current;
    if (!p) return;
    p.setData(data);
  }, [data]);

  useEffect(() => {
    const p = plotRef.current;
    if (!p) return;
    p.redraw(false, false);
    const list = annotations ?? [];
    setMarkers(list.map((a) => ({ a, x: p.valToPos(a.ts / 1000, 'x') })).filter((m) => Number.isFinite(m.x) && m.x >= 0 && m.x <= p.bbox.width / devicePixelRatio));
  }, [annotations, threshold]);

  const tooltip = hover ? (
    <div
      className="chart-tooltip"
      style={{ left: Math.min(hover.left + overLeft + 14, Math.max(0, width - 210)), top: Math.max(0, hover.top - 10) }}
      role="status"
    >
      <div className="tt-time">{seconds ? timeOnly(timestamps[hover.idx]!, true) : dateTime(timestamps[hover.idx]!)}</div>
      {series.map((s) => (
        <div className="tt-row" key={s.label}>
          <span className="tt-key" style={{ background: s.comparison ? 'var(--text-tertiary)' : `var(${s.color})` }} />
          <strong>{s.values[hover.idx] === null || s.values[hover.idx] === undefined ? '—' : yFormat(s.values[hover.idx]!)}</strong>
          <span className="tt-label">{s.label}</span>
        </div>
      ))}
      {threshold && (
        <div className="tt-row">
          <span className="tt-key tt-key-dashed" />
          <strong>{yFormat(threshold.value)}</strong>
          <span className="tt-label">{threshold.label}</span>
        </div>
      )}
    </div>
  ) : null;

  return (
    <div className="time-chart" ref={wrapRef} role="img" aria-label={ariaLabel} onMouseLeave={() => setHover(null)}>
      <div className="chart-canvas" />
      {threshold && (
        <div className="ref-label" style={{ top: 4 }}>
          {threshold.label} {yFormat(threshold.value)}
        </div>
      )}
      {markers.map((m) => (
        <button
          key={m.a.id}
          type="button"
          className={`annotation-marker annotation-${m.a.kind}`}
          style={{ left: m.x + overLeft }}
          title={`${m.a.kind}: ${m.a.title} — ${dateTime(m.a.ts)}`}
          aria-label={`${m.a.kind} annotation: ${m.a.title}`}
        >
          {ANNOTATION_GLYPH[m.a.kind]}
        </button>
      ))}
      {tooltip}
    </div>
  );
}

/** Legend for ≥ 2 series: line keys mirror the marks; text stays in text ink. */
export function ChartLegend({ series }: { series: ChartSeries[] }) {
  if (series.length < 2) return null;
  return (
    <ul className="chart-legend">
      {series.map((s) => (
        <li key={s.label}>
          <span className={`legend-key${s.comparison ? ' legend-key-dashed' : ''}`} style={s.comparison ? undefined : { background: `var(${s.color})` }} />
          {s.label}
        </li>
      ))}
    </ul>
  );
}

/** Accessible table view of the same data. */
export function SeriesTable({ timestamps, series, yFormat = num }: { timestamps: number[]; series: ChartSeries[]; yFormat?: (v: number) => string }) {
  return (
    <div className="series-table">
      <table className="table compact">
        <thead>
          <tr>
            <th>Time</th>
            {series.map((s) => (
              <th key={s.label} className="num">
                {s.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {timestamps.map((t, i) => (
            <tr key={t}>
              <td>{dateTime(t)}</td>
              {series.map((s) => (
                <td key={s.label} className="num">
                  {s.values[i] === null || s.values[i] === undefined ? '—' : yFormat(s.values[i]!)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
