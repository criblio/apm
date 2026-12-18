# Separate APM history from telemetry

The first step is to let operators keep spans and logs in a federated dataset
while using the existing metrics engine for APM's event history. This lets
the alert evaluator read prior decisions and check for retries without
scanning the telemetry dataset for APM events. A mixed query can still
incur the cost and latency of reading raw spans. No speedup has been measured.

## Scope of 0.21.25

- New installations use the [operator setup flow](../development.md#apm-event-storage)
  to create or verify `apm_events`. It is a log dataset. Metrics emission and
  permissions are unchanged.
- In a split plan the affected definitions are `criblapm__home_alerts`,
  `criblapm__alert_history`, `criblapm__incident_grouper`,
  `criblapm__incidents_state`, `criblapm__deploy_events` and
  `criblapm__noise_budget`. Deployment detection reads the telemetry
  source and exports to the event destination.
- The backend checks the exact native alert view, including its telemetry
  source and event destination. The app continues to support the original
  Search evaluator. This work leaves the selected evaluator in control.
- The CLI, manual incident updates, recovery, canaries and replay use the
  same destination. An upgrade preserves a legacy installation's query text.
  The installer never copies, deletes or rewrites existing history.

## Validation

The staging dry run returned 35 unchanged definitions, a configured ruleset
and all accelerated fields. Read-only discovery found one ready metrics
engine and an unused `apm_events` ID. The candidate frontend was loaded
only in a Playwright browser in the staging shell. Configuration kept the
existing event location, offered no create action and opened the search
preview. No installed files changed.

![Configuration retains the current event dataset](screenshots/2026-12-18-event-storage/upgrade.png)

Mocked tests cover first install, cancellation, read-back, idempotent reuse,
permissions, progress after a failed read, engine ambiguity, changing
telemetry to Lake, and refusal to silently replace missing history. Live
dataset creation and cross-dataset ingestion still need validation.

See the [0.21.26 staging results](2026-12-18-event-migration.md) for the
live creation contract and migration checks.

## Next checks before migrating an existing installation

1. In a fresh workspace, check the actual post-create provider, engine and
   retention. If the API cannot select the engine, create the log dataset
   in Search on the metrics engine and use the exact description
   `Cribl APM - alert, incident and deployment history`. Confirm reuse in
   Configuration. No existing unrelated dataset should be relabeled.
2. Provision with a federated source. Verify a marked event round trip,
   metric emission, alert transitions, deployment detection and an incident
   note. Check for misplaced writes in the telemetry dataset. Repeat after
   an upgrade. Compare query latency for the same service and interval.
3. Before any historical transfer, inventory retention and v0 rows, preserve
   original times and logical event IDs, and compare the reconstructed
   memberships, overrides, debounce counters and latest evaluations.
   Test a retry and rollback. Cribl can reset out-of-range timestamps
   when ingesting [Search log events](https://docs.cribl.io/search/create-search-datasets/).
4. Coordinate one writer during cutover. Verify consecutive publications,
   incident membership and a recovery before retiring the previous read path.
   Keep the old dataset and lookups available for rollback.
