import { describe, expect, it } from 'vitest';
import { BackpressureMonitor } from '../../src/backpressure.js';

function monitor() {
  // Redis isn't touched by update(); only the hysteresis rule is under test.
  return new BackpressureMonitor({} as never, { highWatermark: 1000, lowWatermark: 400, memoryHighRatio: 0.85 });
}

describe('BackpressureMonitor hysteresis', () => {
  it('starts shedding at the high watermark and only stops below the low watermark', () => {
    const m = monitor();
    m.lag = 999;
    m.update();
    expect(m.reason).toBeNull();
    m.lag = 1000;
    m.update();
    expect(m.reason).toBe('consumer_lag');
    m.lag = 600; // draining, but still inside the band
    m.update();
    expect(m.reason).toBe('consumer_lag');
    m.lag = 399;
    m.update();
    expect(m.reason).toBeNull();
    m.lag = 600; // back inside the band from below: stays open
    m.update();
    expect(m.reason).toBeNull();
  });

  it('memory pressure wins and clears with its own margin', () => {
    const m = monitor();
    m.memoryRatio = 0.9;
    m.update();
    expect(m.reason).toBe('redis_memory');
    m.memoryRatio = 0.8; // below the threshold but within the 10-point margin
    m.update();
    expect(m.reason).toBe('redis_memory');
    m.memoryRatio = 0.7;
    m.update();
    expect(m.reason).toBeNull();
  });

  it('falls back to lag shedding when memory recovers but lag is still high', () => {
    const m = monitor();
    m.memoryRatio = 0.95;
    m.lag = 5000;
    m.update();
    expect(m.reason).toBe('redis_memory');
    m.memoryRatio = 0.5;
    m.update();
    expect(m.reason).toBe('consumer_lag');
  });
});
