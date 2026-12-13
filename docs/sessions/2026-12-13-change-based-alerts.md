# Change-based service alerts and evaluation quality

The [0.19.5 run](2026-12-13-shared-provisioning.md) showed why a background
rate cannot establish a fault. The 0.19.7 candidate removes the unconditional
5% trigger. It uses a service's own filtered span counts with minimum sample,
effect and pooled sampling-noise checks. [Requirements](../../REQUIREMENTS.md#17-alerting)
give the thresholds and the [roadmap](../../ROADMAP.md) records product
and engineering priorities. No new grants, external service or schedule.

## Why matched windows

During a read-only trial on the homelab, product-catalog produced these
counts with the same candidate classification query.

| Window | Spans | Raw errors | Filtered errors | Filtered rate |
|---|---:|---:|---:|---:|
| Last 15 minutes | 186,880 | 6,536 | 2,837 | 1.52% |
| Prior hour ending one hour ago | 732,064 | 26,050 | 3,750 | 0.51% |
| Prior 15 minutes ending one hour ago | 185,760 | 6,496 | 2,848 | 1.53% |

Raw rates were close to 3.5% throughout. The long reference would have
made the current rate look like a regression. The cause of the difference
in filtered counts remains open. Matching duration is the first control.
A second read-only preview joined the new reference to the evaluator with
exports removed and retries visible. All 17 services had prior counts.
None signaled. This is a spot check.

## Behavior and limits

- The reference lookup includes its refresh time. Pre-upgrade, absent or
  over-20-minute-old references cannot start a new error episode. Existing
  snapshots can lack the two new fields. A pending, firing or resolving
  error episode keeps its original counts while the state is available.
  A gap beyond the 15-minute prior-event read can lose the reference.
- Traffic and service latency also use matched windows. Their existing
  volume gates now see fewer prior samples. Monitor sparse-service recall.
  Per-operation latency still uses its own baseline. A service has one
  health key, so simultaneous signals can mask each other.
- UI comparisons and Investigator hints use the same change thresholds.
  They can read different time ranges and sources. A watch state keeps
  errors visible. It does not by itself demand attention.
- Treat the pooled standard error as a heuristic. Spans and windows are
  correlated. No seasonal model or automated remediation runs in this build.
- The evaluation harness checks the expected signal after activation and
  requires new incident evidence. It only grades the latest new conclusion.
  A regex is weak evidence. The passive frontend case requires six hours
  of measured increase and a pod start predating that period. An absent
  precondition is unscored. Prior scores are not directly comparable.

## Validation

- Node 24, clean dependency install, verification (572 tests), additional
  TypeScript checks for eval and browser tests, static security, production
  build, package and archive inspection passed. Twelve local Chromium checks
  passed, including light and dark Configuration and conclusion isolation.
- Read-only Cribl replay passed 21 labeled samples and four episode states
  in each mode. A ten-cycle read-only Search replay combined the detector
  and framework state machine. Steady 8% errors and an isolated spike
  produced no firing. A sustained rise to 15% fired once, survived a
  shifted rolling reference and resolved once after recovery. Search
  rejected scientific notation during development.
  The final queries use decimal literals. The four payment evidence queries
  returned no positives without a current fault. The passive trend check
  found no qualifying trend or insufficient coverage.
- The provisioning dry run planned 32 unchanged searches and two updates,
  `criblapm__home_alerts_prev` and `criblapm__home_alerts`. Wait for a
  fresh reference before interpreting an installed evaluator. The first
  staged upgrade produced a fresh reference and all 34 definitions matched
  on the next dry run. The UI follow-up shares the attention rule between
  Overview and both map counters. It leaves saved searches unchanged.
- The post-merge [0.19.5 check](https://github.com/criblio/apm/actions/runs/49139530226)
  timed out twice on the evaluator. Bound that test at five minutes and
  retain the durable checks. This does not fix Search queue delays.
- No new injected faults, full-matrix rerun, release or tag in this change.
  The next comparison needs known fault exposure and fresh transitions.

## Staging findings

The first 0.19.6 upgrade changed exactly the two approved saved searches.
The 17 services in each of the first two evaluation buckets all had reference
counts and emitted no firing. The first product-catalog evaluation measured
1.47% against 1.52%. The one-hour Services metric showed 5.49% later. The
metric emitter counts raw errors on entry spans. The alert evaluates
filtered errors across eligible spans. These measurements cannot establish
parity until the time bounds, numerator and denominator agree.

A same-version deployment skipped the UI upload. The host loaded the original
0.19.6 entry filename even though the next build's filename had changed.
The 0.19.7 candidate adds a live check against the archive's actual frontend
entry. It also pairs map reads after the host briefly counted all 16 prior
services as missing before the current window arrived. Regression tests
cover a delayed read, an empty read and one missing service. Provisioning
0.19.7 planned 34 unchanged searches. No new search or backend grants.

## Concurrent writer found during validation

The 17:55 UTC bucket contained 34 health snapshots with 17 distinct event
IDs. None was a firing or a resolution. The scheduled 17:56 job completed
at 18:01:34, after the following scheduled start. A live smoke retry ran
the exporting evaluator during that interval. A producer that checks only
previously committed events cannot exclude a concurrent writer.

CI now stops the real evaluator query at its final projection. The
installed scheduler remains the production writer. CI checks the latest
durable health bucket for the new fields and one copy per event ID. It
still exercises the isolated transition canary and runs all three consumer
queries. Separate the seven-day noise scan from the other consumers, which
also exceeded 150 seconds under contention. Leave the duplicate historical
rows intact. Independent overlapping scheduled executions still need a
platform-level guarantee or reconciliation.
