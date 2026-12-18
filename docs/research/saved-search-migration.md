# Migrating APM saved searches to backend ownership

**17 December update.** [The staged migration](../sessions/2026-12-17-search-handoff.md)
verified three private read-only producers. The manual UI and CLI cover
those IDs. The hold below still applies to the other definitions and to
automatic recovery. See the [current steps](../development.md#move-a-private-schedule-to-apm).

Proposed on 13 December 2026. No production changes are part of this plan.

## Decision

**Hold migration of existing searches.** The [staging pilot](#staging-pilot-results)
verified same-ID recreation. Leader logs confirmed that Search denied dataset
access on all six scheduled attempts without dataset grants. The
[follow-up](#dataset-grant-comparison) verified execution with both narrow
and wildcard grants. Keep existing provisioning until the interruption,
authorization and recovery checks below are complete.

Keep installation and migration controls in Configuration. Add a separate
**Migrate selected searches** action. The person initiating the migration
removes each reviewed legacy definition under their own Search permissions.
The backend creates a replacement with the same ID immediately. The existing
15-minute schedule can resume an approved, interrupted migration. A missing
row alone must never trigger a create.

Keep **Unprovision** separate. It must stop recovery before removing anything,
so an intentional uninstall or reset stays uninstalled. Never use the existing
prefix-wide Unprovision all implementation as a migration step.

## Evidence and limits

- [The staging test](ownership-validation-2026-12-13.md) showed that a temporary
  backend could create and patch its own disabled search. Its PATCH of a
  creator-owned test search returned 403. It did not test same-ID recreation
  or scheduled execution.
- A read-only check on 13 December found 34 visible, enabled, creator-only APM
  searches spanning four creator IDs. All 34 matched the default plan. Neither
  of the two visible workspace notification records referenced these IDs.
  Recheck each installation with an identity able to see all relevant bindings.
- Staging OpenAPI says DELETE on `/search/saved/{id}` removes associated
  scheduled notifications. Restoring a definition cannot guarantee recovery
  of notifications, history, results or the original creator identity.
- The collection previously returned zero visible rows when child access was
  missing. The UI and backend can see different inventories. App-wide
  permissions and backend identities are described in the
  [Cribl Admin Guide](https://docs.cribl.io/apps/admin-guide/).

## Gates before deleting any APM search

1. Test a disposable CLI-created search. Confirm deletion, same-ID recreation,
   app and installation ownership, scheduled execution, result visibility to
   a representative APM reader, and recovery after a failed create. Check that
   a create collision cannot overwrite an existing definition. If it can,
   stop until a create-only operation is available. Exercise a harmless
   schedule first. Separately verify dataset, lookup, history and metrics
   permissions before migrating any search that uses them.
2. Review the temporary collection POST grant with an administrator. APM
   requests only three GET grants. Update the inspector and deployment
   guard together and reject extra grants. Do not grant app-wide DELETE or
   PATCH for this flow. Review who could use POST through the app UI.
3. Establish trusted migration authorization. The existing lifecycle endpoint
   is callable by members. A scheduled body, a browser flag or a member-writable
   KV entry cannot prove approval. One option is an administrator-signed,
   short-lived plan bound to installation, app version, settings digest,
   exact IDs, old and new definition digests, expiry and a unique operation ID.
   Use a trusted single-writer record for progress and replay protection.
   Without trusted authorization and serialization, keep recovery manual.
4. Add a targeted create-only mode to the framework. The existing batch helper
   stops when any unrelated legacy row lacks a receipt. Keep that default.
   For a migration, operate only on approved IDs, compare against the bundled
   plan and check required lookups. Do not classify out-of-batch rows as
   obsolete. Make CLI, CI deploy provisioning and UI Apply respect the same
   handoff so they cannot race to restore a user-owned definition.

## Per-search handoff

1. **Review.** Use the effective installation settings and strict pagination.
   Show IDs, definitions, ownership, dependencies, last successful result,
   notification impact and the expected visibility gap. Exclude edited,
   unexpected, disabled, foreign and ambiguous resources. Skip verified
   current-installation rows. Block searches with bindings until there is
   a separately approved restoration procedure. Preserve lookup data.
2. **Prepare.** Back up the prior definition and dependencies in a protected
   administrator-controlled location. Obtain confirmation naming each ID,
   its deletion and replacement, and irreversible risks. Verify backend
   readiness, permission checks, approval validity and a single active writer.
   Use a short maintenance window where conditional deletes are unavailable.
3. **Remove one.** The UI re-reads the item and bindings just before DELETE.
   Stop on any change or denial. After a successful delete, record a trusted
   handoff for that ID and immediately invoke the backend. If the browser
   closes before the deletion is recorded, require administrator review.
   Never infer successful deletion from absence alone.
4. **Create once.** Recheck the handoff, generation and exact ID. If a resource
   exists, accept it only if both native ownership fields and the managed
   definition match. Otherwise stop. On confirmed absence under verified
   visibility, POST the server-built definition. After a timeout or conflict,
   re-read before retrying. Never patch over a collision.
5. **Verify.** Read back the ID, definition, `appOwner.appId` and
   `appOwner.installationId`. Persist a verified receipt. Wait for a fresh,
   successful scheduled run and check the consumer can read its output before
   advancing. A matching definition alone is insufficient.
6. **Resume or stop.** Let the scheduler retry only previously authorized,
   recorded handoffs, with bounded callbacks, backoff and expiry. Pause on
   403, uncertain visibility, installation change or validation failure.
   Close out approvals on completion, cancellation or uninstall.

## Disposable pilot before migrating APM

Use a temporary Strict app and one constant-only, once-per-minute scheduled
search. Check that the app, search, bindings and recent results are absent.
Record a fingerprint of the existing APM definitions. Give the test backend
only collection POST and GET for the exact canary ID. Keep deletion with the
authorized operator. Check bindings and the expected definition again before
each deletion. Stop for review on any unexpected change.

1. Create the legacy search through the provisioning client. Wait for its
   unique marker in `$vt_results`. Confirm the backend refuses an occupied ID.
2. Delete the canary, verify absence, then invoke the backend immediately.
   Require the same ID, current installation owner and a different result
   marker from a scheduled run. Retry the invocation to check collision handling.
3. Remove the replacement and temporary app. Verify both are absent and
   compare the APM fingerprint with the baseline.

This isolates platform behavior. Separately test deletion by an authorized
member in the UI, restricted reader access, interrupted handoffs and scheduler
recovery before moving any existing APM search.

## Staging pilot results

On 13 December 2026 in main staging, the provisioning client created and
deleted `apmhandoffc922a27__canary`. The temporary Strict app
`apmhandoffc922a27` received collection POST and exact-ID GET only.
Both definitions used a one-minute UTC schedule and printed a distinct
constant. No dataset or lookup access was needed by either canary query.

- The provisioning account saw the legacy result and job ID in `$vt_results`.
  After verified deletion, immediate backend POST returned HTTP 200. The
  replacement had the same ID and the expected app and installation owner.
- The handler skipped POST on both occupied-ID checks. Concurrent creation
  and raw POST collision behavior remain untested.
- Eleven polls spaced at least 15 seconds apart found no replacement marker.
  A sample of recent jobs visible to the provisioning account showed only
  the legacy canary run. The legacy marker remained visible even after cleanup.
  A nonempty result filtered by job name cannot certify a successful migration.
- The replacement and test app were removed. A second read confirmed absence,
  no canary bindings and unchanged fingerprints for all 34 APM definitions.

Require a successful post-handoff job and its matching output before rollout.
The pilot used a CLI identity for deletion and an explicit backend invocation.
UI deletion and scheduled recovery still need separate validation.

## Paired staging test

On 13 December 2026, the temporary Strict app `apmpairc922a27` created
`apmpairc922a27__reused` after verified deletion of a working legacy search
and `apmpairc922a27__fresh` under a previously unused ID. Both POSTs returned
200 and both owners matched the current installation at 01:44:35 UTC.
Both searches were configured with the same one-minute UTC schedule,
with distinct constant markers. The app had saved-search collection POST,
exact-ID GET, jobs collection GET and POST, and job child GET.

Three checks at 01:45:27, 01:46:29 and 01:47:26 UTC found the following.

- The provisioning client and signed-in APM session saw only the legacy
  marker. The client job sample showed only a completed legacy canary.
- The temporary backend saw no matching jobs in the first 150 entries.
  Its diagnostic query failed at job creation with HTTP 500, including
  during the legacy baseline.
- Separate checks through the temporary app's signed-in iframe returned
  HTTP 500 with “All the datasets addressed in this query are disallowed
  by permissions” for both the result query and a constant-only print.
  The backend probe recorded status only.
- Both canaries and the app were removed. Independent checks confirmed
  absence, no visible bindings, unchanged fingerprints for all 34 APM
  definitions and no late replacement markers.

### Leader log evidence

Cribl MCP returned six scheduler failures on 13 December 2026 UTC. Both IDs
triggered every minute. All six failed during job creation in
`applyStageDatasetPermissions` with the same permission error as the iframe.

| Search ID | Failure times (UTC) |
| --- | --- |
| `apmpairc922a27__fresh` | 01:45:06.103, 01:46:05.093, 01:47:09.094 |
| `apmpairc922a27__reused` | 01:45:06.130, 01:46:08.089, 01:47:01.817 |

To reproduce, set Search to 01:42–01:49 UTC on that date and run

```kusto
dataset="cribl_internal_logs"
| where message == "Failed to run scheduled search job"
| where _raw contains "apmpairc922a27"
| project _time, id, reason.message
```

The corresponding Search denial events at 01:45:06.099 and 01:45:06.125
recorded `type=scheduled`, `group=default_search`, `user=apmpairc922a27`
and `datasetCount=1`. The events did not name the resolved dataset.

### Dataset grant comparison

The [Builder Guide](https://docs.cribl.io/apps/builder-guide/) defines
app-wide path and method grants in `config/policies.yml`. The [Search
permissions guide](https://docs.cribl.io/search/sharing/) covers resource
access. Neither explicitly documents the mapping for app-owned searches.

Staging's read-only `GET /system/policies` shows that `SearchBase` includes
`DatasetRead` for both `$vt_dummy` and `$vt_results`. The `DatasetRead`
template grants GET on the dataset path and its children. The paired app
omitted both. The first test package added these entries.

```yaml
policies:
  - object: '/m/default_search/search/datasets/$vt_dummy'
    actions: [GET]
  - object: '/m/default_search/search/datasets/$vt_dummy/*'
    actions: [GET]
  - object: '/m/default_search/search/datasets/$vt_results'
    actions: [GET]
  - object: '/m/default_search/search/datasets/$vt_results/*'
    actions: [GET]
```

On 13 December 2026, the temporary Strict app `apmvtc922a27` created
`apmvtc922a27__dummy` and `apmvtc922a27__print`. One used an explicit
[`$vt_dummy`](https://docs.cribl.io/search/vt_dummy/) query. The other
printed a constant. Both ran every minute with distinct output markers.
The saved-search and job grants stayed the same across the upgrade.

| Installed policy | Confirmed completed runs per search (UTC) |
| --- | --- |
| Named virtual tables above, verified 02:12:56 | 02:13, 02:14, 02:15 |
| GET `/m/default_search/search/datasets/*`, verified 02:15:26 | 02:16, 02:17 |

The backend reported five completions per ID. Job timestamps confirmed
fresh runs after the grant changed. The backend, provisioning client and
signed-in APM session read both markers in each phase. No restricted-reader
or real telemetry dataset test was performed. Both searches and the app
were removed. Independent checks verified cleanup and matching fingerprints
for all 34 existing APM definitions. No production searches were migrated.

### Runtime dataset selection

The [Builder Guide](https://docs.cribl.io/apps/builder-guide/) supports
path parameters and child wildcards. It rejects brace expressions such as
`${datasetId}`. The [Admin Guide](https://docs.cribl.io/apps/admin-guide/)
requires a package upgrade to change the declared endpoints. The internal
`DatasetRead` template syntax is not an app configuration variable.

An offline package check preserved these GET patterns. Only the final
pattern was tested live. Treat all three as broad access across dataset IDs.

| Path under `/m/default_search/search/datasets` | Intended match |
| --- | --- |
| `/:datasetId` | Any single dataset ID |
| `/:datasetId/*` | Child resources of any dataset |
| `/*` | Child paths under the dataset collection |

APM's runtime selection determines which dataset the query requests.
It cannot restrict the grant to the selected dataset. A narrower option
is to package an administrator-reviewed list of exact dataset paths and
permit runtime selection within that list. APM 0.19.4 proposes the broad read
as an interim grant pending [SEARCH-17152](https://taktak.atlassian.net/browse/SEARCH-17152).
Keep the literal group prefix to avoid the separate wildcard group issue
[SEARCH-16508](https://taktak.atlassian.net/browse/SEARCH-16508). Test the
effective access of a restricted member before adopting any broader policy.

## Rollout and recovery

Start with one non-exporting panel cache such as
`criblapm__home_service_time_series` after verifying its consumers. Validate
Home sparklines through the real host. Then migrate independent caches in
small batches. Plan coordinated cutovers for the alert and incident chains
and metric emitters. Avoid overlapping writers, duplicate events and gaps
in lookup state. Use the actual plan for each installation, including its
metrics setting.

On failure, stop the next deletion, revoke pending retries and inspect the
exact failed ID. If absent, offer an explicitly approved restore from the
backup under an authorized user. If present but unhealthy, require manual
review before changing it. Verify a fresh result after restoration. Record
any history or binding loss. A restored user-owned search stays outside
backend management until migration is retried.

Completion requires every intended ID to have the current native owner and
matching definition, verified scheduled results, intact notification and
lookup behavior, no duplicate writers, and an empty pending queue.
Track narrower permissions and supported adoption in SEARCH-17151.
