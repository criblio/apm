# Phase 3 · Dataset View compatibility

December 22, 2026. Untagged 0.23.x. See [ADR 0002](../decisions/0002-telemetry-mapping.md)
and [independent monitoring](../decisions/0003-application-monitoring.md).

## Test plan

1. Compare a physical OTel source and a view that passes through its records.
   Check one closed interval and a narrower interval inside it. Require real
   span IDs, nested service names, nanosecond timings and the same coverage.
2. Exercise the generated telemetry reads for scheduled and interactive
   queries. Keep reads sequential and private. Remove terminal exports,
   exclude event-only and cached-only readers, and account for empty results.
   Check saved-search ownership separately. Never provision a writer for this test.
3. Compare job time and bytes scanned where the Leader reports them. Use
   aggregate results only in the report. Repeat on Lake and engine data.
4. Test member access with hidden definitions, denied access, and clipped
   or unusable results. Keep preview independent of monitoring eligibility.

## Operator experience in 0.23.4

Use **Applications → Manage applications → Open preview → Check view coverage**.
The check runs on demand with the member's existing access. The 10-minute
window ends two minutes behind the current minute to reduce late arrivals.
The second query repeats the last five minutes. The card checks event
timestamps, overlapping counts, the last timestamp and field presence.
Inspect a sample trace separately to validate individual IDs and timing.
The comparison can catch a missing half of the interval. It cannot prove
the absence of a filter that consistently removes events from both reads.

![Synthetic view check with partial span fields](screenshots/2026-12-22-dataset-views/view-coverage.png)

## Evidence and cost

The [CLI benchmark](../development.md#benchmark-a-dataset-view) generates
the actual panel and schedule KQL. It excludes seven schedules that read
only APM events or cached output. It tests joins and lookups on the reader
side. Fourteen probes compare complete bounded rows including multiplicity.
The others compare output counts, with the sampled attribute catalog
marked separately. Private result sets are checked for truncation.

The staging engine baseline used December 22, 2026 from 01:18 to 01:20 UTC.
Times are Search execution times. Bytes come from job metrics. These totals
exclude fixture discovery, coverage checks and retries. They describe a
single short test window, with no extrapolation to normal schedule costs.

| Generated reads | Jobs | Median ms | p95 ms | Bytes scanned |
|---|---:|---:|---:|---:|
| Scheduled sources | 24 | 471 | 1,169 | 3,890,603,527 |
| Individual percentile backfills | 6 | 379 | 402 | 608,661,123 |
| Interactive | 38 | 382 | 1,051 | 3,083,899,024 |
| Total | 68 | 402 | 1,051 | 7,583,163,674 |

Appending a count after `mv-expand` produced zero rows for grouped latency
on this Leader. Replaying the same two reads with a row limit returned 96
service rows and 246 operation rows across all three percentiles. The table
uses those corrected runs. The benchmark compares these rows directly.

All 68 reads completed. Thirteen returned empty results. The interval
lacked dataset metric records. Seven metric field queries exercised syntax
with a placeholder. A returned aggregate on empty data cannot establish
metric coverage. Native Metrics Datasets remain outside view support.

## Open gates

No accessible Dataset View was present at staging preflight. Keep views
preview-only. Run paired fixtures on the engine and on federated Lake v2
with real spans, logs, errors and dataset metrics. Verify the view under
the scheduling identity and a member with view-only access. Check the
effect of saved time bounds on historical baselines. Recheck the definition
before binding and define the response to an external edit. The phase 2 live
isolation test also remains open. Keep the mapper and release tag pending.
