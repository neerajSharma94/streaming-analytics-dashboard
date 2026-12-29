import { describe, expect, it } from 'vitest';
import { diffBuckets, histogramQuantile, parsePrometheus, quantileFromBuckets, sumMetric, bucketsOf } from '../src/index.js';

const text = `# HELP http_request_duration_seconds Request latency
# TYPE http_request_duration_seconds histogram
http_request_duration_seconds_bucket{le="0.01",route="/a"} 50
http_request_duration_seconds_bucket{le="0.05",route="/a"} 90
http_request_duration_seconds_bucket{le="0.1",route="/a"} 100
http_request_duration_seconds_bucket{le="+Inf",route="/a"} 100
http_request_duration_seconds_count{route="/a"} 100
events_total{status="accepted"} 1200
events_total{status="rejected"} 30
weird_label{path="a \\"quoted\\" value"} 1
`;

describe('prometheus parsing', () => {
  const samples = parsePrometheus(text);

  it('parses samples and labels, skipping comments', () => {
    expect(samples).toHaveLength(8);
    expect(samples.find((s) => s.name === 'weird_label')?.labels.path).toBe('a "quoted" value');
  });

  it('sums counters with optional label filters', () => {
    expect(sumMetric(samples, 'events_total')).toBe(1230);
    expect(sumMetric(samples, 'events_total', { status: 'rejected' })).toBe(30);
  });

  it('estimates quantiles like histogram_quantile()', () => {
    expect(histogramQuantile(samples, 'http_request_duration_seconds', 0.5)).toBeCloseTo(0.01, 6);
    // rank 95 falls in (0.05, 0.1] holding 10 obs, 5 into it → 0.075
    expect(histogramQuantile(samples, 'http_request_duration_seconds', 0.95)).toBeCloseTo(0.075, 6);
  });

  it('returns null for an empty histogram and does not interpolate into +Inf', () => {
    expect(quantileFromBuckets([{ le: Infinity, count: 0 }], 0.5)).toBeNull();
    expect(
      quantileFromBuckets(
        [
          { le: 1, count: 1 },
          { le: Infinity, count: 10 },
        ],
        0.99,
      ),
    ).toBe(1);
  });

  it('diffs cumulative snapshots to get interval quantiles', () => {
    const before = bucketsOf(samples, 'http_request_duration_seconds');
    const after = before.map((b) => ({ le: b.le, count: b.count + (b.le >= 0.1 ? 10 : 0) }));
    const delta = diffBuckets(after, before);
    expect(delta.map((d) => d.count)).toEqual([0, 0, 10, 10]);
    expect(quantileFromBuckets(delta, 0.5)).toBeCloseTo(0.075, 6);
  });
});
