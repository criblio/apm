import { describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import type { DependencyEdge } from '../../../api/types';
import { CallPath, flowDots, pathSignals } from '../paths';

const link = (callCount: number, errorCount = 0, p95DurUs = 1000): DependencyEdge => ({
  parent: 'a',
  child: 'b',
  callCount,
  errorCount,
  p95DurUs,
});
const start = new Vector3();
const end = new Vector3(12, 0, 0);

describe('3D dependency signals', () => {
  it('orders speeds by traffic, independent of lookback scale and extreme callers', () => {
    const speeds = (k: number) =>
      pathSignals([0, 1, 50, 100, 1000, 1e10].map((n) => link(n * k))).map((s) => s.speed);
    const values = speeds(1);
    expect(values[0]).toBe(0);
    for (let i = 1; i < values.length; i++) {
      expect(values[i]).toBeGreaterThan(values[i - 1]);
      expect(values[i]).toBeCloseTo(speeds(60)[i]);
    }
    expect(values.at(-1)).toBeLessThanOrEqual(9);
    expect(flowDots(new CallPath(start, end, 0, 0), 0, 0)).toEqual([]);
  });

  it('uses only the error fraction on the directed path, including parallel topics and peer calls', () => {
    const edges: DependencyEdge[] = [
      { ...link(1000, 1), kind: 'database' },
      { ...link(100, 1), kind: 'messaging', topic: 'a' },
      { ...link(100, 5), kind: 'messaging', topic: 'b' },
      { ...link(20), parent: 'b', child: 'a' },
    ];
    const signals = pathSignals(edges);
    expect(signals.map((s) => s.error?.bucket)).toEqual(['watch', 'warn', 'critical', undefined]);
    expect(new Set(signals.map((s) => s.lane)).size).toBe(4);
    expect(
      pathSignals([...edges].reverse())
        .reverse()
        .map((s) => s.lane),
    ).toEqual(signals.map((s) => s.lane));
  });

  it('increases wave amplitude with p95 and anchors the curve at both ends', () => {
    const peaks = [0, 1000, 30_000, 300_000, 10_000_000].map((us) => {
      const [{ wave }] = pathSignals([link(100, 0, us)]);
      const path = new CallPath(start, end, wave, 0);
      expect(path.getPoint(0)).toEqual(start);
      expect(path.getPoint(1).distanceTo(end)).toBeLessThan(1e-10);
      return Math.max(...path.getPoints(80).map((p) => Math.abs(p.y)));
    });
    expect(peaks[0]).toBe(0);
    for (let i = 1; i < peaks.length; i++) expect(peaks[i]).toBeGreaterThan(peaks[i - 1]);
    expect(peaks.at(-1)).toBeLessThan(1);
    expect(pathSignals([link(NaN, NaN, NaN)])[0]).toMatchObject({ wave: 0, speed: 0, error: undefined });
  });

  it('moves dots by arc length on unequal curves, including vertical and wavy links', () => {
    for (const b of [new Vector3(0, 6, 0), end, new Vector3(36, 3, 8)]) {
      const curve = new CallPath(start, b, 0.9, 0);
      const [point] = flowDots(curve, 5, 0.18);
      let distance = 0;
      for (let i = 1; i <= 50; i++)
        distance += point(i / 100, new Vector3()).distanceTo(point((i - 1) / 100, new Vector3()));
      expect(distance).toBeCloseTo(2.5, 1);
      expect(point(0, new Vector3()).distanceTo(point(curve.getLength() / 5, new Vector3()))).toBeLessThan(
        1e-8,
      );
    }
  });
});
