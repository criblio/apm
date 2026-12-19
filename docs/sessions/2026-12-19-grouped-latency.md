# Grouped latency verification

## Why change these six searches

On December 19 the staging audit measured 190 completed runs of each
original percentile search. Together the six averaged 12.59 CPU seconds
per five-minute cycle. At five-minute cadence two grouped searches remove
1,152 scheduled starts per day. Service and operation percentiles must
still be computed from their own raw populations. Averaging operation
percentiles would change the service distribution.

Each group now computes p50, p95 and p99 in one `summarize`. It expands
three constant labels *after* aggregation and exports one scalar value
for each minute and label. This avoids the union that previously lost
rows. The [metrics export contract](https://docs.cribl.io/search/export/)
and [mv-expand syntax](https://docs.cribl.io/search/mv-expand/) describe
the operators. Expansion before a lookup export remains unsafe.

## Staging trials before migration

The independent reference ran each original single-percentile calculation
over the same closed UTC interval. Isolated gauge names received the
grouped export. We checked the timestamp, service, operation where
applicable, quantile, value and sample count for every point. Four
temporary series families expire with normal retention.

| Window end on December 19 | Minutes | Service points | Operation points | Missing, duplicate or dropped |
| --- | ---: | ---: | ---: | ---: |
| 17:55 UTC | 5 | 240 | 603 | 0 |
| 17:55 UTC | 15 | 720 | 1,809 | 0 |

These windows overlap. Across 3,372 comparisons the grouped calculations
matched the separate queries exactly. The largest absolute difference
after storage was below 0.000000000000015 ms. A synthetic check including
missing, zero, negative and long durations matched all three original
aggregations. These tests cover one staging engine and do not establish
behavior at arbitrary cardinality.

## Late arrivals

One early staging run started at +8.8 seconds. Nineteen of 606 operation
values differed from a later read, all in the last minute. The same grouped
and separate queries agreed on the closed data. The next service run at
+3.1 seconds differed on four values. We sampled the same closed minute
again and found 1,608 spans at +2 seconds, rising to 1,668 at +12 seconds
and stable through +72 seconds. Nine operation percentile values changed.

At five and ten minutes the grouped schedules now run one minute later.
Both time bounds shift by the same minute. For example the 12:06 UTC
five-minute run covers 12:00 through the end of 12:04 with
`earliest=-6m@m` and `latest=-1m@m`. Relative bounds use scheduled time.
The tradeoff is one minute of additional chart delay. Telemetry reaching
Search even later may still change a later comparison. The evaluator,
one- and two-minute schedules, split writers and backfill stay unchanged.

## Catch-up during a change of phase

On staging the scheduler caught up the new 18:41 slot at 18:43 UTC
after the old 18:40 slot had already run. Both covered 18:35 to 18:40.
The trial left two copies of 840 gauge points (240 service and 600
operation). Every pair had the same minimum and maximum. A longer
average that includes this interval can still overweight these minutes.
Do not replay it again. Let those samples expire under normal retention.

The operator migration now checks that the latest completed jobs ended
exactly at the intended boundary. On each writer it activates, it puts
that boundary before export as an inclusive lower limit on the minute.
A catch-up job can run but cannot write an already-covered minute.
Provisioning preserves the validated epoch, never an arbitrary saved
expression. Selective backfills remain independent. A read-only replay
over both actual intervals retained zero points from the old window and
all 843 from the next. This check does not rewrite any historical data.

## Upgrade contract

- New installations keep the p95 IDs and create only two latency writers.
  Existing split plans stay split. Even after migration backfill probes
  and repairs one quantile at a time so one present label cannot hide
  another missing label.
- Follow [the operator commands](../development.md#group-latency-schedules).
  Require the exact six member-owned definitions, full notification
  visibility, no bindings and no other changes. After the jobs settle,
  run in the middle of the interval. Keep 30 seconds before the next
  tick. Avoid concurrent upgrades or provisioning.
- Grouping disables `criblapm__metric_req_lat_p50`,
  `criblapm__metric_op_lat_p50`, `criblapm__metric_req_lat_p99` and
  `criblapm__metric_op_lat_p99`. It updates
  `criblapm__metric_req_lat_p95` and `criblapm__metric_op_lat_p95` in
  place. Restoring splits the two grouped writers before re-enabling
  individual labels. Roll back schedules before downgrading the app.
- On interruption inspect the next preview. A previously disabled
  schedule is retained. Do not replay a PATCH with an unknown result.
  An interrupted switch can leave some labels absent. Resolve that
  before starting a backfill. A normal upgrade never deletes those IDs.
- Run `npm run search:latency` after the two new jobs have completed.
  It reads the exact scheduled interval, submits six bounded reference
  percentile calculations without exports and checks means and
  point multiplicity via PromQL. It refuses incomplete or oversized
  evidence. Late spans can change the reference. Investigate a mismatch
  before rewriting any gauge.

## Publication timing

The first 190 completed alert publication jobs had a median start delay
of 29.60 seconds after minute two. [Schedule jitter](https://docs.cribl.io/search/scheduled-searches/)
can push delivery close to the minute-three incident grouper. The
[optional timing adjustment](../development.md#reduce-publication-jitter)
affects only the read-only publication. It leaves the one-minute writer
offset, alert debounce, bindings and
destination settings unchanged. A publication time does not establish
that anyone received a notification.
