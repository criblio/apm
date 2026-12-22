import { activeId } from './applicationScope';
import { derivedName } from './eventDataset';
import { assertReadOnlyKql, KqlSafetyError } from './kqlSafety';
import { SEED_LOOKUPS } from './provisionedSearches';

// The framework permits $vt_results for dashboard reads. A model cannot
// supply the jobName filter that separates applications in that dataset.
// Keep the same boundary when displaying evidence from a saved session.
export function investigationKql(query: string, datasets: string[]) {
  const read = assertReadOnlyKql(query, datasets);
  if (/\$vt_|\bexternaldata\b/i.test(read) || (activeId && /\b(?:lookup|union|join)\b/i.test(read))) {
    throw new KqlSafetyError('Use a single read from the current telemetry dataset.');
  }
  for (const match of read.matchAll(/\|\s*lookup\b/gi)) {
    const table = /^\s+(\w+)\s+on\s/i.exec(read.slice(match.index + match[0].length))?.[1];
    if (!SEED_LOOKUPS.some(({ name }) => derivedName(name) === table)) {
      throw new KqlSafetyError('Use a lookup from the current application or read the telemetry dataset directly.');
    }
  }
  return read;
}
