import { CubicBezierCurve3, Vector3 } from 'three';
import type { DependencyEdge } from '../../api/types';
import { healthFromRate } from '../../utils/health';

const measured = (value: number) => Number.isFinite(value) && value > 0;

// These are observations on the directed edge in the selected window.
// A service alert (or an error on a different caller) says nothing about it.
export function pathError(edge: DependencyEdge) {
  return measured(edge.callCount) && measured(edge.errorCount)
    ? healthFromRate(edge.errorCount / edge.callCount, edge.callCount)
    : undefined;
}

export function pathSignals(edges: DependencyEdge[]) {
  const calls = edges
    .map((e) => e.callCount)
    .filter(measured)
    .sort((a, b) => a - b);
  // Anchor speed to the middle of the fleet so one huge fan-out doesn't
  // freeze every other path. All counts cover the same lookback.
  const median = calls.length
    ? Math.sqrt(calls[Math.floor((calls.length - 1) / 2)]) * Math.sqrt(calls[Math.floor(calls.length / 2)])
    : 1;
  const pairs = new Map<string, DependencyEdge[]>();
  for (const edge of edges) {
    const pair = JSON.stringify([edge.parent, edge.child].sort());
    if (!pairs.has(pair)) pairs.set(pair, []);
    pairs.get(pair)!.push(edge);
  }
  const lanes = new Map<DependencyEdge, number>();
  for (const pair of pairs.values()) {
    // Separate reciprocal calls and distinct topics that share endpoints.
    pair.sort(
      (a, b) =>
        a.parent.localeCompare(b.parent) ||
        (a.kind ?? 'rpc').localeCompare(b.kind ?? 'rpc') ||
        (a.topic ?? '').localeCompare(b.topic ?? ''),
    );
    pair.forEach((edge, i) => lanes.set(edge, (i - (pair.length - 1) / 2) * Math.min(1.45, 5 / pair.length)));
  }
  return edges.map((edge) => {
    const speed = measured(edge.callCount) ? 1 + 8 / (1 + Math.sqrt(median / edge.callCount)) : 0;
    // Absolute p95, half scale at 30 ms. A fast path stays nearly smooth
    // even if it's the slowest in an otherwise very fast fleet.
    const wave = measured(edge.p95DurUs) ? edge.p95DurUs / (edge.p95DurUs + 30_000) : 0;
    return { edge, speed, wave, lane: lanes.get(edge)!, error: pathError(edge) };
  });
}

// Tube, arrowhead and particles sample the same curve. The envelope
// brings each lane back to the service centers with a smooth tangent.
export class CallPath extends CubicBezierCurve3 {
  private readonly normal: Vector3;
  private readonly amplitude: number;
  private readonly cycles: number;
  private readonly lane: number;

  constructor(a: Vector3, b: Vector3, wave: number, lane: number) {
    const reach = Math.min(4, Math.max(1.1, Math.abs(b.x - a.x) * 0.38));
    const bend = new Vector3(reach, 0, 0.55);
    super(a, a.clone().add(bend), b.clone().sub(bend), b);
    const axis = b.clone().sub(a);
    const distance = axis.length();
    axis.normalize();
    const up = Math.abs(axis.y) > 0.9 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0);
    this.normal = up.addScaledVector(axis, -axis.dot(up)).normalize();
    this.amplitude = wave * Math.min(0.88, distance * 0.088);
    this.cycles = Math.min(5, Math.max(2, Math.round(distance / 4)));
    this.lane = lane;
  }

  override getPoint(t: number, target = new Vector3()) {
    const base = super.getPoint(t, target);
    const offset = this.lane + this.amplitude * Math.sin(2 * Math.PI * this.cycles * t);
    return base.addScaledVector(this.normal, offset * Math.sin(Math.PI * t) ** 2);
  }
}

// Travel by distance, not Bézier parameter or trips per second. Equal
// volumes move equally fast on long, short and winding paths.
export function flowDots(curve: CallPath, speed: number, phase: number) {
  if (!speed) return [];
  const length = curve.getLength();
  if (length < 0.01) return [];
  const count = Math.max(1, Math.ceil(length / 10));
  return Array.from({ length: count }, (_, i) => {
    const start = (i + phase) / count;
    return (seconds: number, target: Vector3) =>
      curve.getPointAt((start + (seconds * speed) / length) % 1, target);
  });
}
