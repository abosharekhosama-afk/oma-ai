import { describe, expect, it } from 'vitest';
import { postMetricWindowFor } from './post-metric-window';

const PUB = new Date('2026-12-01T00:00:00Z');
const at = (hours: number) => new Date(PUB.getTime() + hours * 3_600_000);

describe('postMetricWindowFor (H24 / D7 / D30 bucketing)', () => {
  it('buckets by post age', () => {
    expect(postMetricWindowFor(PUB, at(0))).toBe('H24');
    expect(postMetricWindowFor(PUB, at(24))).toBe('H24');
    expect(postMetricWindowFor(PUB, at(36))).toBe('H24');
    expect(postMetricWindowFor(PUB, at(36.1))).toBe('D7');
    expect(postMetricWindowFor(PUB, at(7 * 24))).toBe('D7');
    expect(postMetricWindowFor(PUB, at(10 * 24))).toBe('D7');
    expect(postMetricWindowFor(PUB, at(10 * 24 + 1))).toBe('D30');
    expect(postMetricWindowFor(PUB, at(30 * 24))).toBe('D30');
    expect(postMetricWindowFor(PUB, at(35 * 24))).toBe('D30');
  });

  it('returns null past the last window, for invalid input and far-future publish dates', () => {
    expect(postMetricWindowFor(PUB, at(35 * 24 + 1))).toBeNull();
    expect(postMetricWindowFor(null, at(1))).toBeNull();
    expect(postMetricWindowFor('not-a-date', at(1))).toBeNull();
    expect(postMetricWindowFor(PUB, at(-1))).toBeNull();
    // A few minutes of clock skew is tolerated.
    expect(postMetricWindowFor(PUB, at(-0.05))).toBe('H24');
    expect(postMetricWindowFor(PUB.toISOString(), at(2))).toBe('H24');
  });
});
