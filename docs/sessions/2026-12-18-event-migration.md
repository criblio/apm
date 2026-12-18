# Prepare APM event history on a lakehouse engine

## Main staging on December 18, 2026

APM 0.21.27 now stores its event history in `apm_events` on the same
lakehouse engine as `metrics`. Telemetry and original history remain in
`otel`. This upgrade required no new app grants.

![Verified event storage in Configuration](screenshots/2026-12-18-event-storage/verified-app-events.png)

### Cutover and verification

- Verified 153,392 records across 44 contiguous intervals, including both
  measurements in 53 [archived pairs](#archived-evaluation-retries).
  The total covers each interval at copy time. The rolling 30-day retention
  window moves during the copy.
- Matched all 204 events in the final hour and rebuilt 21 incident
  memberships from 103 hours of history. Two late incident jobs blocked
  earlier attempts before any patches. At 21:49 UTC the guard confirmed
  a settled cycle, then the operator command changed the six definitions
  and `settings/app`. All 35 searches matched the updated plan.
- Each of the 21:50 and 21:55 UTC evaluations published 17 snapshots.
  All 34 matched durable IDs and decisions in `apm_events` and none
  appeared in `otel`. All 17 alerts carried their previous status, good
  and bad counters and fire count across both boundaries. The independent
  incident rebuild still matched all 21 memberships.
- Comparing 36 hours before the switch through APM readers matched all
  40 transitions, derived episodes and 12 noise-budget rows. Both sources
  had zero deployment rows in that sample.

Search returned some numeric and boolean fields as text after projecting
the historical rows. APM converts these fields on read. The value hashes
use the string representation and do not verify native types. The operator
command now restores numeric and boolean types in its final projection.
An export-free replay matched the original types and values of all 34
alert fields across 17 snapshots. Existing copies were left intact.
External queries over the migrated history should cast fields explicitly.
New backend writes retained native types.

### Preparation before the switch

The initial storage preparation created `apm_events` and kept the
original writer, readers and settings in place.

| Check | Result |
| --- | --- |
| Create and read back | Same provider and engine as metrics, schema version 1, retention 30 days |
| Accepted event time | 30 days before to one day after ingestion |
| Direct user and team grants | Both lists empty for both datasets. Review inherited permissions separately. |
| Existing installation | APM 0.21.23, backend active, 35 unchanged definitions |
| Candidate | 0.21.26, verified in a browser-only staging preview, no new grants |
| 20:05–20:20 UTC, end exclusive | 51 unique source events, zero destination events. Export-free copy preview also selected 51. |

The staging Leader rejected the generic `DatasetCriblSearch` request with
HTTP 400. Its validator requires `engine` and `retentionPeriod`. The candidate
resolves the actual engine ID from `metrics` and sets both, plus
`expectedRelativeTimeRange`. The window matters because Search can
[reset timestamps outside it](https://docs.cribl.io/search/create-search-datasets/).
The original 30-day inventory exceeded the client timeout. Its private job
was canceled and the queue drained. Use short, sequential windows.
Two comparisons agreed on the sample. This cannot establish full historical
coverage or speedup. Local checks passed for 851 unit tests and 101 browser
tests, plus package inspection and static security checks. The live round trip later confirmed two marked
events on the destination
and neither on the source. A first copy matched all 51 records in the
sample. A split export receipt reported 3,810 records in progress and 91
at completion. Independent readback matched all 3,901. No replay was needed.

## First-run setup

In 0.21.27, **Configuration → Setup** asks for the existing telemetry name
when the saved search inventory is empty and no event destination is bound.
Choose **Set up event storage** and review both names, retention and the
shared settings change. The app resolves the metrics engine, creates the
log dataset through Search, reads it back and saves both names in one KV
write. Scheduled search provisioning stays unavailable until verification
succeeds. The CLI uses the same creation and verification code. For a new
workspace with a different source, see [first install](../development.md#first-install).

![New installation with a federated telemetry source](screenshots/2026-12-18-event-storage/first-run.png)

The 0.21.27 checks passed for 874 unit tests, 103 local Chromium tests,
type checking, lint, packaging, inspection and static security checks.
The browser tests used synthetic data. A blank installation without
`otel` or saved settings accepted a Lake source. Changing the source
invalidated a pending confirmation. A lost response after creation left KV
unchanged. Retry verified and reused the dataset with one creation request
in total. The existing installation preview in the staging host offered no
create action and its provisioning dry run had 35 unchanged definitions.

## Operator workflow

Use an operator with access to the original APM searches, both datasets
and their access lists. Inspect the environment before any writes. The
commands below assume the source in staging. The tool checks the source
against the active settings and fixes the destination at `apm_events`.

```sh
npm run provision:events -- --review otel apm_events
npm run provision:events -- --compare otel apm_events START_SEC END_SEC
```

The review checks installed definitions and previews the six routing
changes. The comparison uses private jobs and returns only aggregate counts
to the console. It compares event ID hashes, exact timestamps and
[SHA-256 fingerprints](https://docs.cribl.io/search/hash-sha256/) of projected
fields, including debounce counters, references, notes and deployment data.
Use whole Unix seconds for a completed interval. Single-window commands
accept up to one hour.
The start is inclusive and the end exclusive. Keep a five-minute margin
inside retention. Stop at 5,000 events and split larger intervals.
On a read timeout the CLI tries to cancel only its own private job after
checking the job ID, exact query and running or queued status. Check the
reported job ID if cancellation is uncertain. Exports are never canceled or
retried automatically. Keep the original bounds for a retry. An empty window proves nothing
about coverage outside that window.

The following commands are separate explicit operations. Confirm the
workspace, destination, changes and any permanent appends before use.

| Operation | Effect |
| --- | --- |
| `--prepare SOURCE apm_events` | Create the dataset if absent, or verify placement and reuse it. No KV or writer changes. |
| `--canary SOURCE apm_events` | Append two marked synthetic events. Verify one of each datatype on the destination and neither on the source. |
| `--copy SOURCE apm_events START_SEC END_SEC` | Append only missing product events for one reviewed interval. Recheck settings, inventory, storage and access before export. Check export statistics and independently read back the destination. |
| `--backfill SOURCE apm_events START_SEC END_SEC` | Copy a reviewed interval of up to 30 days in consecutive windows of at most 18 hours. Append only missing rows. |
| `--audit-history SOURCE apm_events START_SEC END_SEC` | Check the same windows without exporting. Stop on the first mismatch. |
| `--verify-state SOURCE apm_events` | Verify the most recent 15 minutes and compare the staged rebuild to the current private fold. |
| `--preview-switch SOURCE apm_events` | Check the deployed version, owners, definitions and bindings without patching resources. |

### Archived evaluation retries

An older installation can have two measurements for the same alert in the
same evaluation bucket. The main staging copy stopped on 53 such pairs.
Both records in each pair were non-transition evaluations. Only the event
times, request counts and error rates varied.

Keep normal copying strict. Inspect the affected interval before deciding
whether both observations should move. For reviewed pairs, use
`--backfill-retries SOURCE apm_events START_SEC END_SEC` and the matching
read-only `--audit-retries`. The full interval must be at least a day old.
Both rows must have distinct timestamps within one five-minute bucket.
A second fingerprint must match on all projected fields except request
counts and error rates. The transfer joins on ID and time, then verifies
every field separately on both copies. Changed decisions, third copies,
duplicate transitions and other event types still block the transfer.
Keep `repeats` in these receipts. The pre-switch check counts all retained
physical records and distinct IDs and checks the difference against the
reviewed total. Live routing keeps the existing event-ID uniqueness rules.

Copy uses an explicit column list and excludes validation records. It
does not export raw telemetry. Incident text and investigation summaries
can be sensitive. The tool stops on direct grants, unknown records,
unsupported legacy rows, unreviewed duplicate IDs, truncated
results, or a conflicting destination record. On a timeout or ambiguous
write, inspect the original job and compare the identical window after
ingestion settles. Never replay a write blindly.

## Before switching routing

Two additional 15-minute samples, six and 29 days back, each matched 54
distinct supported IDs in the source and zero in the destination. Both datasets use the same
provider. Its direct user and team access lists were empty. The current
private snapshot carried 21 memberships and required 102 hours of incident
history at the time of review.

After copying, run `npm run provision:events -- --verify-state otel apm_events`
before switching. It checks the latest 15 minutes of event fingerprints,
then rebuilds incident membership from the staged dataset and the current
alert publication. It compares all carried fields, including manual status
and severity changes, against the same installation's private snapshot
before and after the rebuild. It stops if the source changes or no valid
snapshot is available. This check complements the full interval audit.
In staging the empty destination correctly failed the recent-history gate.

Keep the original writer active during preparation. Verify the marked round
trip, then copy and compare reviewed intervals. Track coverage independently,
including retention boundaries, IDs repeated across windows and late arrivals.
Run a final overlap check and verify the incident fold against the current
private state using [the recovery procedure](../development.md#recover-private-incident-state).

The affected definitions are `criblapm__home_alerts`, `criblapm__alert_history`,
`criblapm__incident_grouper`, `criblapm__incidents_state`,
`criblapm__deploy_events` and `criblapm__noise_budget`. Changing KV alone
cannot switch the active backend.

## Switch an existing backend installation

Keep the successful JSON lines from the verified backfill or audit. Save
one JSON array in chronological order with one receipt per interval.
Each receipt has `source`, `target`, `start`, `end`, `events` and `missing`.
Review the retained history boundary and wait for the intentional five-minute
margin to expire. The receipts must cover the entire retained interval up to
the last hour. Recheck any interrupted interval independently before using
its receipt. Never splice together results from different workspaces.

Upgrade the app with routing unchanged. Preview the switch, then copy the
last missing events using the bounded commands above. Pause manual incident
edits and other provisioning during the switch. Only after explicit approval
for all six definitions and `settings/app`, run the following as the operator.

```sh
npm run provision:events -- --switch otel apm_events receipts.json
```

The command supports the five-minute backend evaluator on legacy storage.
It checks coverage, counts distinct IDs on the destination, compares the
final hour and verifies the cold rebuild. It requires a settled minute-four
interval after the incident job completes and before second 40 of that
minute. If it misses the window, review the new tail before trying again.
It retains the six definitions in memory, updates the native view last and
then binds the shared setting. Verification checks all scheduled searches.
Failure during the switch restores only the exact replacements it can still
verify. Reconcile any ambiguous responses or intervening edits manually.

Keep the original dataset. Check at least two consecutive publications with
`npm run provision:alerts -- --verify criblapm__home_alerts` after the view
finishes in each cycle. Verify the old source has no new evaluation IDs,
the current incident membership matches, and the alert counters continue.
If a later problem requires reversing routing, reconcile any intervening
events before restoring the previous writer.
