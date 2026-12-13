import type { ScenarioDeclaration } from './types.js';

// A still-firing alert cannot emit a new transition for the next fault.
// Give repeated services a different service's run in between when possible.
export function interleaveServices<T extends Pick<ScenarioDeclaration, 'expectedService'>>(all: T[]): T[] {
  const pending = [...all];
  const ordered: T[] = [];
  while (pending.length) {
    const previous = ordered.at(-1)?.expectedService;
    const index = pending.findIndex(s => s.expectedService !== previous);
    ordered.push(pending.splice(Math.max(0, index), 1)[0]);
  }
  return ordered;
}
