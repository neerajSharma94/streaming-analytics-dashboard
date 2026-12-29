/**
 * Pure, CPU-heavy functions the UI hands to a Web Worker so large result
 * sets (10k-row breakdowns, retention matrices, long series) never block the
 * main thread. The same functions run inline in tests and as a fallback.
 */
import type { BreakdownRow, RetentionCohort } from '@driftline/shared';
import { averageRetention, retentionRates } from '@driftline/shared/analytics';

export interface SortFilterInput {
  rows: BreakdownRow[];
  query: string;
  sortKey: 'key' | 'events' | 'users' | 'share';
  dir: 'asc' | 'desc';
  totalEvents: number;
}

export interface SortFilterOutput {
  rows: (BreakdownRow & { share: number })[];
  matchedEvents: number;
}

export function sortFilter({ rows, query, sortKey, dir, totalEvents }: SortFilterInput): SortFilterOutput {
  const q = query.trim().toLowerCase();
  const filtered = q ? rows.filter((r) => r.key.toLowerCase().includes(q)) : rows.slice();
  const withShare = filtered.map((r) => ({ ...r, share: totalEvents > 0 ? r.events / totalEvents : 0 }));
  const sign = dir === 'asc' ? 1 : -1;
  withShare.sort((a, b) => {
    const k = sortKey === 'share' ? 'events' : sortKey;
    const av = a[k];
    const bv = b[k];
    if (typeof av === 'string' && typeof bv === 'string') return sign * av.localeCompare(bv);
    return sign * ((av as number) - (bv as number)) || a.key.localeCompare(b.key);
  });
  let matchedEvents = 0;
  for (const r of withShare) matchedEvents += r.events;
  return { rows: withShare, matchedEvents };
}

function csvField(v: unknown): string {
  if (v === null || v === undefined) return '';
  let s = String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(input: { columns: string[]; rows: unknown[][] }): string {
  const lines = [input.columns.map(csvField).join(',')];
  for (const r of input.rows) lines.push(r.map(csvField).join(','));
  return `${lines.join('\r\n')}\r\n`;
}

export interface RetentionView {
  rates: (number | null)[][];
  average: (number | null)[];
  maxPeriods: number;
}

export function retentionView(cohorts: RetentionCohort[]): RetentionView {
  const rates = retentionRates(cohorts);
  return { rates, average: averageRetention(cohorts), maxPeriods: rates[0]?.length ?? 0 };
}

/**
 * Largest-Triangle-Three-Buckets downsampling: keeps the visual shape of a
 * long series (spikes survive) while cutting points to what the chart can show.
 */
export function lttb(input: { x: number[]; y: number[]; threshold: number }): { x: number[]; y: number[] } {
  const { x, y, threshold } = input;
  const n = x.length;
  if (threshold >= n || threshold < 3) return { x, y };
  const outX = [x[0]!];
  const outY = [y[0]!];
  const every = (n - 2) / (threshold - 2);
  let a = 0;
  for (let i = 0; i < threshold - 2; i++) {
    const avgStart = Math.floor((i + 1) * every) + 1;
    const avgEnd = Math.min(Math.floor((i + 2) * every) + 1, n);
    let avgX = 0;
    let avgY = 0;
    for (let j = avgStart; j < avgEnd; j++) {
      avgX += x[j]!;
      avgY += y[j]!;
    }
    const len = Math.max(1, avgEnd - avgStart);
    avgX /= len;
    avgY /= len;
    const rangeStart = Math.floor(i * every) + 1;
    const rangeEnd = Math.floor((i + 1) * every) + 1;
    let maxArea = -1;
    let next = rangeStart;
    for (let j = rangeStart; j < rangeEnd; j++) {
      const area = Math.abs((x[a]! - avgX) * (y[j]! - y[a]!) - (x[a]! - x[j]!) * (avgY - y[a]!));
      if (area > maxArea) {
        maxArea = area;
        next = j;
      }
    }
    outX.push(x[next]!);
    outY.push(y[next]!);
    a = next;
  }
  outX.push(x[n - 1]!);
  outY.push(y[n - 1]!);
  return { x: outX, y: outY };
}

export const tasks = { sortFilter, toCsv, retentionView, lttb };
export type Tasks = typeof tasks;
