/**
 * APM-specific dataset reconciliation. Defines what the app
 * expects on the `otel` dataset and delegates the read/diff/patch
 * shape to @criblio/app-utils.
 *
 * Two pieces:
 *
 *   1. A `dataset-rulesets/default` rule named `opentelemetry_demo`
 *      that adds an `extendExpression` flattening
 *      `resource.attributes['service.name']` → top-level
 *      `service_name` and `status.code` → top-level `status_code`.
 *
 *   2. An `acceleratedFields` array on the dataset itself listing
 *      the five fields that drive ~every query.
 *
 * The rule binds a specific input to the original Lakehouse dataset.
 * Never install it for another source or redirect an existing input.
 *
 * Used by:
 *   - Settings page "Dataset acceleration" panel (apply on click).
 *   - `scripts/provision.ts` (apply during `npm run deploy`).
 *   - Boot-time banner-detection logic (status only).
 */
import {
  datasetPath,
  rulesetPath,
  getRulesetRuleStatus,
  ensureAcceleratedFields,
  ensureRulesetRule,
  type AcceleratedFieldsStatus,
  type AcceleratedFieldsResult,
  type DatasetRule,
  type RulesetRuleStatus,
  type RulesetRuleResult,
} from '@criblio/app-utils/dataset-provisioner';
import type { HttpClient } from '@criblio/app-utils/provisioner';
import { getCurrentDataset } from '@criblio/app-utils/backend-state';
import { getEventDataset } from './eventDataset';
import { kqlDatasetId } from './kqlSafety';

// ────────────────────────────────────────────────────────────────
// Expected state — APM/otel specifics
// ────────────────────────────────────────────────────────────────

export const DATASET_ID = 'otel';
export const RULESET_PATH = rulesetPath();
export const DATASET_PATH = datasetPath(DATASET_ID);

/** The rule id the app expects in the default ruleset. */
export const EXPECTED_RULE_ID = 'opentelemetry_demo';

export const EXPECTED_RULE: DatasetRule = {
  id: EXPECTED_RULE_ID,
  name: 'opentelemetry_demo',
  sendDataTo: 'destinationDataset',
  dataset: DATASET_ID,
  kustoExpression: '__inputId="open_telemetry:opentelemetry-demo"',
  extendExpressionEnabled: true,
  extendExpression:
    'service_name=coalesce(resource.attributes["service.name"], service.name),' +
    'status_code=status.code',
};

export const EXPECTED_ACCELERATED_FIELDS: readonly string[] = [
  'service_name',
  'status_code',
  'kind',
  'name',
  'parent_span_id',
] as const;

/**
 * Loose match against the rule's extend expression. Both
 * `service_name=` and `status_code=` assignments must be present
 * somewhere in the expression. Whitespace and exact RHS don't
 * matter — users may have customized the expression and we don't
 * want the reconciler reverting their tweaks.
 */
function hasFlatteningAssignments(rule: DatasetRule): boolean {
  const expr = rule.extendExpression;
  if (!expr) return false;
  const normalized = expr.replace(/\s+/g, '');
  return (
    normalized.includes('service_name=') &&
    normalized.includes('status_code=')
  );
}

// ────────────────────────────────────────────────────────────────
// Status (no writes)
// ────────────────────────────────────────────────────────────────

export interface DatasetProvisioningStatus {
  kind: 'managed';
  ruleset: RulesetRuleStatus;
  acceleratedFields: AcceleratedFieldsStatus;
}

type UnmanagedDataset = { kind: 'lake' | 'manual'; detail: string };
export type DatasetStatus = DatasetProvisioningStatus | UnmanagedDataset;

interface DatasetInfo {
  id: string;
  type: string;
  engine?: string;
  engineDeleted?: boolean;
  managedBy?: string;
  cacheConnectionInfo?: { acceleratedFields?: string[] };
}

export async function accelerationTarget(http: HttpClient): Promise<UnmanagedDataset | { kind: 'managed'; info: DatasetInfo }> {
  const id = kqlDatasetId(getCurrentDataset());
  let info: DatasetInfo | undefined;
  try {
    const response = await http.get(datasetPath(id)) as { items?: DatasetInfo[] };
    if (response.items?.length === 1) info = response.items[0];
  } catch {
    throw new Error(`Could not read dataset ${id}. Check the dataset name and App Settings → Permissions.`);
  }
  if (info?.id !== id || !info.type) {
    throw new Error(`Could not verify dataset ${id}. Check the selected dataset in Search.`);
  }
  if (info.type === 'cribl_lake') {
    return {
      kind: 'lake',
      detail: getEventDataset() === id
        ? `APM can read spans and logs from ${id} in Cribl Lake. Alert, incident and deployment events require a separate Search Engine dataset.`
        : `APM reads ${id} through Cribl Lake. The default acceleration rule does not apply. Events use ${getEventDataset()}.`,
    };
  }
  if (info.type !== 'cribl_search' || typeof info.engine !== 'string' || !info.engine.trim() ||
      info.engineDeleted || info.managedBy) {
    return { kind: 'manual', detail: `Skipping acceleration. No eligible Lakehouse engine was verified for ${id}.` };
  }
  if (id !== DATASET_ID) {
    return { kind: 'manual', detail: `APM leaves acceleration for ${id} unchanged. The built-in rule is specific to the ${DATASET_ID} Lakehouse dataset.` };
  }
  return { kind: 'managed', info };
}

export async function getStatus(
  http: HttpClient,
): Promise<DatasetStatus> {
  const target = await accelerationTarget(http);
  if (target.kind !== 'managed') return target;
  const present = target.info.cacheConnectionInfo?.acceleratedFields ?? [];
  const missing = EXPECTED_ACCELERATED_FIELDS.filter(field => !present.includes(field));
  const ruleset = await getRulesetRuleStatus(http, RULESET_PATH, EXPECTED_RULE_ID, hasFlatteningAssignments);
  return { kind: 'managed', ruleset, acceleratedFields: { ok: !missing.length, present, missing } };
}

// ────────────────────────────────────────────────────────────────
// Apply (writes; idempotent)
// ────────────────────────────────────────────────────────────────

export interface ApplyResult {
  ruleset: RulesetRuleResult;
  acceleratedFields: AcceleratedFieldsResult;
}

export async function apply(http: HttpClient): Promise<ApplyResult | UnmanagedDataset> {
  const target = await accelerationTarget(http);
  if (target.kind !== 'managed') return target;
  if (getCurrentDataset() !== DATASET_ID) throw new Error('Dataset changed. Review setup again.');
  const [ruleset, acceleratedFields] = await Promise.all([
    ensureRulesetRule(http, RULESET_PATH, EXPECTED_RULE, {
      validate: hasFlatteningAssignments,
    }),
    ensureAcceleratedFields(http, DATASET_PATH, EXPECTED_ACCELERATED_FIELDS),
  ]);
  return { ruleset, acceleratedFields };
}
