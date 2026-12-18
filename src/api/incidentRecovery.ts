import type { ProvisionedSearch } from '@criblio/app-utils/provisioner';
import { sources } from './decisionInputs.js';
import { incidentStateFold, INCIDENT_FOLD_RETENTION_DAYS } from './queries.js';

type Row = Record<string, unknown>;
const fields = ['incident_id', 'svc', 'status', 'severity', 'opened_at', 'first_seen',
  'last_fire_at', 'fire_n', 'n_svcs', 'inc_last_fire', 'root_service', 'title',
  'o_status', 'o_status_time', 'o_severity'] as const;
const numeric = new Set(['opened_at', 'first_seen', 'last_fire_at', 'fire_n', 'n_svcs',
  'inc_last_fire', 'o_status_time']);
export const recoveryLimit = 1000;

// Compare the entire state carried into the next cycle, including overrides.
// Never print a service name, incident title or ID on a mismatch.
export function membershipSnapshot(rows: Row[]) {
  if (!rows.length || rows.length > recoveryLimit) throw Error('Missing or truncated incident state.');
  const seen = new Set<string>();
  const members = rows.map(row => {
    const key = JSON.stringify([row.incident_id, row.svc]);
    if (!row.incident_id || !row.svc || seen.has(key)) throw Error('Ambiguous incident membership.');
    seen.add(key);
    return JSON.stringify(fields.map(field => {
      const value = row[field];
      if (numeric.has(field) ? !Number.isFinite(value) : typeof value !== 'string') {
        throw Error('Invalid incident field ' + field);
      }
      return value;
    }));
  });
  return JSON.stringify(members.sort());
}

export function recoveryHours(rows: Row[], now = Date.now()) {
  membershipSnapshot(rows);
  const oldest = Math.min(...rows.flatMap(row => [Number(row.first_seen), Number(row.opened_at)]));
  // Leave room for verification and one scheduled run. Never widen a
  // recovery silently to cover an older incident.
  const hours = Math.ceil((now / 1000 - oldest + 1800) / 3600);
  if (oldest <= 0 || oldest > now / 1000 || hours > 24 * INCIDENT_FOLD_RETENTION_DAYS) {
    throw Error('Incident history is outside the supported recovery window.');
  }
  return hours;
}

export function recoveryDefinition(fold: ProvisionedSearch, hours: number): ProvisionedSearch {
  if (fold.id !== sources.members || fold.query !== incidentStateFold()) throw Error('Unexpected incident definition.');
  if (!Number.isInteger(hours) || hours < 1 || hours > 24 * INCIDENT_FOLD_RETENTION_DAYS) {
    throw Error('Invalid recovery window.');
  }
  return {
    ...fold, query: incidentStateFold('recovery'),
    earliest: '-' + hours + 'h',
  };
}
