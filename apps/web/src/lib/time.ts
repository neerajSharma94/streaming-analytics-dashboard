import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router';
import { RANGE_PRESETS, type RangePreset } from '@driftline/shared';

export const PRESET_LABELS: Record<RangePreset, string> = {
  '15m': 'Last 15 minutes',
  '1h': 'Last hour',
  '6h': 'Last 6 hours',
  '24h': 'Last 24 hours',
  '7d': 'Last 7 days',
  '30d': 'Last 30 days',
  '90d': 'Last 90 days',
};

export interface TimeRange {
  preset: RangePreset | null;
  from: number;
  to: number;
}

/** Re-render every `ms`, aligned to wall-clock multiples (keeps cache keys stable across components). */
export function useNow(ms: number): number {
  const [now, setNow] = useState(() => Math.floor(Date.now() / ms) * ms);
  useEffect(() => {
    const id = setInterval(() => setNow(Math.floor(Date.now() / ms) * ms), Math.min(ms, 5000));
    return () => clearInterval(id);
  }, [ms]);
  return now;
}

export function isPreset(v: string | null): v is RangePreset {
  return v !== null && v in RANGE_PRESETS;
}

/**
 * The time range lives in the URL (?range=24h or ?from=&to=) so every view is
 * linkable and the back button works. Relative ranges slide forward; `to` is
 * rounded to 15 s so concurrent panels share cache entries.
 */
export function useTimeRange(defaultPreset: RangePreset = '24h') {
  const [params, setParams] = useSearchParams();
  const now = useNow(15_000);
  const rangeParam = params.get('range');
  const fromParam = params.get('from');
  const toParam = params.get('to');

  const range = useMemo<TimeRange>(() => {
    if (fromParam && toParam && !rangeParam) {
      const from = Number(fromParam);
      const to = Number(toParam);
      if (Number.isFinite(from) && Number.isFinite(to) && to > from) return { preset: null, from, to };
    }
    const preset = isPreset(rangeParam) ? rangeParam : defaultPreset;
    const to = now + 15_000;
    return { preset, from: to - RANGE_PRESETS[preset], to };
  }, [rangeParam, fromParam, toParam, now, defaultPreset]);

  const setPreset = (preset: RangePreset) =>
    setParams(
      (p) => {
        p.set('range', preset);
        p.delete('from');
        p.delete('to');
        return p;
      },
      { replace: true },
    );

  const setCustom = (from: number, to: number) =>
    setParams(
      (p) => {
        p.delete('range');
        p.set('from', String(Math.round(from)));
        p.set('to', String(Math.round(to)));
        return p;
      },
      { replace: true },
    );

  return { range, setPreset, setCustom };
}
