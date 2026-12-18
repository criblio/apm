# Moving private scheduled results to APM

Main staging, 17 December 2026 UTC. The operator approved private
same-ID recreation of the comparison and its required dependencies.
Cached runs and the original creator may be lost. No change to Results
Access, agent permissions, automatic investigation triggers, alert query
logic or dataset acceleration was requested.

## Scope and controls

- The initial owner inventory returned 35 creator-only APM definitions
  and no matching notifications in the two visible records. The four
  sources and their comparison had three distinct user identities.
- [Framework PR 128](https://github.com/criblio/cribl-search-app-framework/pull/128)
  published app-tooling 0.5.5. Inspection and preinstall verify the
  exact four GET grants plus POST for the saved-search collection.
  This grant allows app users to create unrelated searches. Keep access
  under review. There is no app-wide job, PATCH or DELETE permission.
- The CLI and Settings share inspection, same-ID confirmation, notification
  checks and independent readback. Cribl blocks the management status API
  in the iframe. The backend uses the [documented installation context](https://docs.cribl.io/apps/builder-guide/)
  to check the native app owner. The CLI also compares the deployment ID.
  The endpoint calls the framework's create-only handoff helper for one
  bundled definition. Only the operator removes a legacy ID.
- Review and approval are manual. There is no durable queue or exclusive
  lock across installations. Keep other provisioning and deployments
  idle. An interrupted operation requires review. See [operator steps](../development.md#move-a-private-schedule-to-apm).

## Evidence

- 0.21.5 transferred only `criblapm__decision_inputs`. The other 62
  workspace definitions kept their original checksum. The 22:45 private
  result still returned 403. The 22:50 app-owned job completed with zero
  rows. The operator could read results from all the upstream owners.
- 0.21.6 added Settings review. The actual signed-in browser confirmed
  `criblapm__sysarch_dependencies` once, issued one DELETE and one
  handoff and confirmed the installed owner. Both 22:55 jobs completed
  privately. The producer returned 19 edges. All 19 reached the app-owned
  projection. No other source rows reached it at that point.
- 0.21.7 added dependency and lookup checks. The 23:00 private jobs
  for `criblapm__home_service_summary` and `criblapm__svc_operations`
  returned 17 and 41 rows respectively. These matched the previous
  user-owned runs.
- At 23:02 Search refused to create `criblapm__home_alerts` under the
  app identity. The Leader logged a missing Lakehouse dataset export
  permission. We verified absence and restored the original definition
  under the operator before its next tick. Both the 23:01 and 23:06
  runs completed with 17 distinct event IDs, no duplicates and no fires.
  No other writer was moved.
- The 23:10 comparison still contained only 19 dependency edges. At
  23:10 we checked for edits and notifications again and restored the
  comparison to the operator. The three read-only producers stayed
  private and app-owned.

## Limits and recovery

0.21.8 restricts the backend, CLI and Settings to the three verified
read-only inputs. The UI allows only one active review or transfer per
page. A user with access to the original definition can still lose access
to the new private output. Validate access before proceeding further.

The staging Search runtime policy contains a separate
`GET /m/default_search/search/srr/exportToSearchEngine` capability.
This is an authorization rule for [export](https://docs.cribl.io/search/export/).
Adding it to APM could authorize dataset writes across the app. No such
grant was installed. Its sufficiency remains unverified. A future trial
should test creation and scheduled execution with a disposable writer
before transferring the alert evaluator. Keep the comparison manual
until a fresh projection includes decisions under the app identity.

## 0.21.8 verification

- Lint, 749 unit tests, type checks, bundle loading, packaging, grant
  inspection, static security checks and 90 local browser tests passed.
  Coverage includes both themes, keyboard navigation, cancellation,
  denied access, notification bindings, changed definitions, overlapping
  reviews, stale installation IDs and lost create responses.
- Preinstall found 35 matching definitions and current acceleration.
  After deployment the CLI verified three installation owners, 32
  creator-only definitions and no unknown owners. In the installed UI
  all three ownership checks succeeded with writes blocked. All 12
  read-only host checks passed.
- Operator replay of durable events from 22:30 to 23:12:25 UTC covered
  153 rows across nine cycles. After 17 initial values, TypeScript matched
  136 of 136 subsequent decisions. No invalid rows or gaps. None fired.
  This checks continuity during the handoff. App-identity parity, noisy
  faults and new incident attachments still need independent evidence.
