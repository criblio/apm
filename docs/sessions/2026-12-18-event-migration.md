# Prepare APM event history on a lakehouse engine

## Main staging on December 18, 2026

Created `apm_events` as a Search log dataset alongside `metrics`. The active
backend, scheduled definitions, incident lookup and `settings/app` stayed
on their original paths. The original event destination is `otel`.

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
tests, plus package inspection and static security checks. The write paths
for validation events and history transfer have only been tested with mocks.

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
Use whole Unix seconds for a completed interval of at most one hour.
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

Copy uses an explicit column list and excludes validation records. It
does not export raw telemetry. Incident text and investigation summaries
can be sensitive. The tool stops on direct grants, unknown records,
unsupported legacy rows, duplicate IDs within the interval, truncated
results, or a conflicting destination record. On a timeout or ambiguous
write, inspect the original job and compare the identical window after
ingestion settles. Never replay a write blindly.

## Before switching routing

The live canary, history copy and switch remain pending. Keep the original
writer active during preparation. Verify the marked round trip, then copy
and compare reviewed intervals. Track coverage independently, including
retention boundaries, IDs repeated across windows and late arrivals.
Run a final overlap check and verify the incident fold against the current
private state using [the recovery procedure](../development.md#recover-private-incident-state).

The affected definitions are `criblapm__home_alerts`, `criblapm__alert_history`,
`criblapm__incident_grouper`, `criblapm__incidents_state`,
`criblapm__deploy_events` and `criblapm__noise_budget`. The staging command
cannot patch them. Changing KV alone cannot switch the active backend.
For an approved change, retain the verified definitions and settings for
rollback. Coordinate a single writer and check consecutive publications,
retries, alert counters, incident membership and recovery before accepting
the switch. Reconcile any events written during a rollback. Preserve both
datasets until validation is complete.
